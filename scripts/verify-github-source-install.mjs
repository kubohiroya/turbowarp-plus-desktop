import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const dependencyRoot = process.env.TW_PLUS_SOURCE_INSTALL_DEPENDENCIES ?? process.env.TW_PLUS_EDITOR_SOURCE;
assert.ok(dependencyRoot, 'Set the pinned Editor checkout or an isolated installation of its exact public dependencies');
const dependencies = createRequire(path.resolve(dependencyRoot, 'package.json'));
const loader = await import(pathToFileURL(dependencies.resolve('@kubohiroya/turbowarp-extension-loader/scratch-vm')));
const {parseExtensionMetadata} = dependencies('@kubohiroya/turbowarp-extension-security-dialog');
const Zip = dependencies('@turbowarp/jszip');
const {transformSync} = require('@babel/core');
const filename = path.join(root, 'src-renderer-webpack/editor/gui/github-extension-source-install.js');
const {code} = transformSync(await readFile(filename, 'utf8'), {filename, configFile: false, babelrc: false,
  presets: [[require.resolve('@babel/preset-env'), {targets: {node: 'current'}, modules: 'commonjs'}]]});
const feedback = await import(new URL('../src-renderer-webpack/editor/gui/source-build-feedback.mjs', import.meta.url));
const imports = {'./local-extension-authoring.js': loader,
  './extension-source-metadata.js': {parseExtensionMetadata}, './source-build-feedback.mjs': feedback};
const module = {exports: {}};
new Function('require', 'module', 'exports', code)(name => {
  assert.ok(Object.hasOwn(imports, name), name); return imports[name];
}, module, module.exports);
const {connectGitHubExtensionSourceInstall} = module.exports;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const origin = {kind: 'github', repository: 'owner/repository', commit: 'a'.repeat(40)};
const job = '11111111-1111-4111-8111-111111111111';
const bytes = Buffer.from('/**\n * @name Fixture\n */\nScratch.extensions.register({getInfo(){return {id:"fixture",name:"Fixture",blocks:[]};}});');
const api = Buffer.from(JSON.stringify({formatVersion: 1, id: 'fixture', blocks: [], menus: []}));
const map = Buffer.from(JSON.stringify({version: 3, sources: ['src/index.ts'], names: [], mappings: ''}));
const marker = Buffer.from(JSON.stringify({formatVersion: 1, id: 'fixture', bundle: {file: 'fixture.js', sha256: hash(bytes)},
  api: {file: 'extension-manifest.json', sha256: hash(api)}, sourceMap: {file: 'fixture.js.map', sha256: hash(map)}}));
const fixtureFiles = [['fixture.js', bytes], ['fixture.js.map', map], ['extension-manifest.json', api], ['extension-development.json', marker]];
const result = {job, status: 'ready', id: 'fixture', source: origin, sha256: hash(bytes),
  receipt: {formatVersion: 1, profile: 'turbowarp-typescript-v1', execution: 'sandboxed', source: origin,
    compiler: {name: 'rolldown', version: '1.3.4', integrity: 'sha512-' + 'A'.repeat(86) + '=='},
    snapshotSHA256: 'b'.repeat(64), lockfileSHA256: 'c'.repeat(64), outputs: Object.fromEntries(fixtureFiles.map(([name, data]) => [name, hash(data)]))},
  files: fixtureFiles};
const reports = [];

async function scenario (name, port, repository, expectedSource, {allow = true, failLoad = false, cancelReview = false} = {}) {
  const vm = new EventEmitter();
  const original = JSON.stringify({targets: [], extensions: [], meta: {semver: '3.0.0'}});
  let project = original;
  let applications = 0;
  let authorizations = 0;
  let shouldFail = failLoad;
  let host;
  vm.extensionManager = {isExtensionLoaded: () => false};
  vm.saveProjectSb3 = async () => typeof project === 'string' ? project : new Uint8Array(project);
  vm.loadProject = async input => {
    host.projectLoadStarted(input);
    applications++;
    if (shouldFail) { shouldFail = false; throw new Error('Fixture VM load failed'); }
    project = typeof input === 'string' ? input : new Uint8Array(input);
  };
  host = loader.createExtensionAuthoringController(vm, {zip: Zip, ports: {
    trustProvider: {authorize: async (resolved, {signal}) => {
      authorizations++;
      assert.equal(applications, 0, 'Execution permission must precede the project change');
      assert.equal(resolved.execution, 'sandboxed');
      if (cancelReview) {
        const result = new Promise(resolve => signal.addEventListener('abort', () => resolve({allowed: false}), {once: true}));
        queueMicrotask(() => { void connection.cancel(); });
        return result;
      }
      return {allowed: allow, scope: 'digest', sha256: resolved.sha256};
    }}, fetcher: {fetch: async () => assert.fail('Embedded additions must not fetch source code')}
  }});
  loader.setExtensionAuthoringHost(vm, host);
  const states = [];
  const connection = connectGitHubExtensionSourceInstall(vm, port, value => states.push(value));
  try {
    await connection.inspect(repository);
    assert.equal(states.at(-1).phase, 'ready', JSON.stringify(states.at(-1)));
    const inspected = states.at(-1).candidate;
    assert.equal(applications, 0);
    assert.equal(authorizations, 0);
    await connection.add();
    if (!allow || failLoad || cancelReview) {
      assert.equal(states.at(-1).phase, cancelReview ? 'idle' : 'error');
      assert.equal(project, original, 'Denied or failed additions must keep the original project');
      assert.equal(authorizations, 1);
      reports.push({name, passed: true, originalProjectPreserved: true, authorizations});
    } else {
      assert.equal(states.at(-1).phase, 'added', JSON.stringify(states.at(-1)));
      const archive = await Zip.loadAsync(project);
      const saved = JSON.parse(await archive.file('project.json').async('string'));
      const spec = saved.turboWarpPlus.extensions.find(value => value.id === inspected.id);
      assert.equal(spec.sha256, inspected.sha256);
      assert.equal(spec.execution, 'sandboxed');
      assert.equal(spec.source.type, 'embedded-file');
      assert.equal(spec.source.url, `https://github.com/${expectedSource.repository}/tree/${expectedSource.commit}`);
      assert.equal(hash(await archive.file(spec.source.path).async('uint8array')), inspected.sha256);
      assert.ok(saved.extensions.includes(inspected.id));
      assert.equal(authorizations, 1);
      if (host.supportsSourceBuildRecords === true) {
        assert.equal(saved.turboWarpPlus.schemaVersion, 2);
        assert.equal(spec.build.artifacts.length, 4);
        for (const artifact of spec.build.artifacts) {
          assert.equal(hash(await archive.file(artifact.path).async('uint8array')), spec.build.receipt.outputs[artifact.file]);
        }
      } else assert.equal(spec.build, undefined);
      reports.push({name, passed: true, sb3BytesAndCommitPreserved: true, sha256: spec.sha256, authorizations,
        buildReceiptAndFourArtifactsPreserved: host.supportsSourceBuildRecords === true});
    }
  } finally { connection.dispose(); host.dispose(); }
}

const fixturePort = () => ({
  begin: async () => ({job, status: 'prepared', id: 'fixture', source: origin}),
  build: async () => ({job, status: 'ready', id: 'fixture', source: origin}),
  status: async () => ({job, status: 'ready', id: 'fixture', source: origin}),
  result: async () => structuredClone(result), cancel: async token => { assert.equal(token, job); }
});
await scenario('ordinary Loader addition', fixturePort(), origin.repository, origin);
await scenario('Loader execution denial', fixturePort(), origin.repository, origin, {allow: false});
await scenario('cancel during Loader permission review', fixturePort(), origin.repository, origin, {cancelReview: true});
await scenario('Loader rollback after VM failure', fixturePort(), origin.repository, origin, {failLoad: true});

if (process.env.TW_PLUS_SOURCE_BUILD_ELECTRON && process.env.TW_PLUS_SOURCE_BUILD_RESOURCES) {
  const {createStandardExtensionBuilder} = require('../src-main/standard-extension-source-build');
  const {installGitHubExtensionSourceJobs} = require('../src-main/github-extension-source-jobs');
  const builder = createStandardExtensionBuilder({isPackaged: true, executable: process.env.TW_PLUS_SOURCE_BUILD_ELECTRON,
    resources: path.resolve(process.env.TW_PLUS_SOURCE_BUILD_RESOURCES)});
  assert.ok(builder);
  const contents = new EventEmitter();
  contents.mainFrame = {url: 'tw-editor://./plus-gui/gui.html'};
  const handlers = new Map();
  installGitHubExtensionSourceJobs({on() {}, handle: (name, callback) => handlers.set(name, callback)}, contents, {builder, enabled: true});
  const event = {sender: contents, senderFrame: contents.mainFrame};
  const port = Object.fromEntries(['begin', 'status', 'build', 'result', 'cancel'].map(name => [name,
    async (...args) => structuredClone(await handlers.get('github-extension-source-' + name)(event, ...structuredClone(args)))]));
  // Resolve the exact public Template commit through the same begin operation used by the UI.
  const begin = port.begin;
  port.begin = request => begin({...request, ref: 'v0.13.2', expectedCommit: '13ff059a303963e583ca1d7a7f06ca158d05ae71'});
  try {
    await scenario('public GitHub source through native compiler and Loader', port,
      'kubohiroya/turbowarp-extension-template', {repository: 'kubohiroya/turbowarp-extension-template', commit: '13ff059a303963e583ca1d7a7f06ca158d05ae71'});
  } finally { contents.emit('destroyed'); }
}
const evidence = {node: process.versions.node, loader: JSON.parse(await readFile(new URL('../package.json',
  pathToFileURL(dependencies.resolve('@kubohiroya/turbowarp-extension-loader'))), 'utf8')).version,
  reports, vmIsFixture: true, ipcTransportIsFixture: true, productRendererOrGuiTested: false};
if (process.env.TW_PLUS_SOURCE_INSTALL_EVIDENCE) await writeFile(process.env.TW_PLUS_SOURCE_INSTALL_EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
