const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {transformSync} = require('@babel/core');

const root = path.resolve(__dirname, '../src-renderer-webpack/editor/gui');
const sha = value => createHash('sha256').update(value).digest('hex');
const job = '11111111-1111-4111-8111-111111111111';
const origin = {kind: 'github', repository: 'owner/repository', commit: 'a'.repeat(40)};
const load = async getHost => {
  const source = await import('../src-renderer-webpack/editor/gui/source-build-feedback.mjs');
  const filename = path.join(root, 'github-extension-source-install.js');
  const {code} = transformSync(readFileSync(filename, 'utf8'), {filename, configFile: false, babelrc: false,
    presets: [[require.resolve('@babel/preset-env'), {targets: {node: 'current'}, modules: 'commonjs'}]]});
  const imports = {'./local-extension-authoring.js': {getExtensionAuthoringHost: getHost},
    './extension-source-metadata.js': {parseExtensionMetadata: () => ({name: 'Fixture', banner: 'https://unwanted.test/image'})},
    './source-build-feedback.mjs': source};
  const module = {exports: {}};
  new Function('require', 'module', 'exports', code)(name => {
    assert.ok(Object.hasOwn(imports, name), name); return imports[name];
  }, module, module.exports);
  return module.exports;
};
function output () {
  const bytes = Buffer.from('Scratch.extensions.register({getInfo(){return {id:"fixture",name:"Fixture",blocks:[]};}});');
  const hash = sha(bytes);
  const api = Buffer.from('{"formatVersion":1,"id":"fixture","blocks":[],"menus":[]}');
  const map = Buffer.from('{"version":3,"sources":["src/index.ts"],"names":[],"mappings":""}');
  const marker = Buffer.from(JSON.stringify({formatVersion: 1, id: 'fixture', bundle: {file: 'fixture.js', sha256: hash},
    api: {file: 'extension-manifest.json', sha256: sha(api)}, sourceMap: {file: 'fixture.js.map', sha256: sha(map)}}));
  const files = [['fixture.js', bytes], ['fixture.js.map', map], ['extension-manifest.json', api], ['extension-development.json', marker]];
  return {job, status: 'ready', id: 'fixture', source: origin, sha256: hash,
    receipt: {formatVersion: 1, profile: 'turbowarp-typescript-v1', execution: 'sandboxed', source: origin,
      compiler: {name: 'rolldown', version: '1.3.4', integrity: 'sha512-' + 'A'.repeat(86) + '=='},
      snapshotSHA256: 'b'.repeat(64), lockfileSHA256: 'c'.repeat(64), outputs: Object.fromEntries(files.map(([name, data]) => [name, sha(data)]))},
    files, measurements: {inputBytes: 100, outputBytes: bytes.length}};
}
async function setup (t, overrides = {}, add) {
  const states = [];
  const calls = [];
  const events = new Map();
  const recoveries = [];
  const result = output();
  const authoring = {onProjectReplacement: callback => { events.set('replacement', callback); return () => events.delete('replacement'); },
    onDispose: callback => { events.set('dispose', callback); return () => events.delete('dispose'); },
    add: add ?? (async (request, options) => {
      calls.push(['add', request]);
      options.onPrepared({id: request.id, sha256: sha(request.bytes), execution: request.execution, source: request.source,
        ...(request.build && {build: {receipt: request.build.receipt,
          artifacts: request.build.files.map(([file]) => ({file, sha256: request.build.receipt.outputs[file]}))}})});
    })};
  const host = {begin: async request => { calls.push(['begin', request]); return {job, status: 'prepared', id: 'fixture', source: origin}; },
    status: async () => ({job, status: 'ready', id: 'fixture', source: origin}),
    build: async () => { calls.push(['build']); return {job, status: 'ready', id: 'fixture', source: origin}; },
    result: async () => structuredClone(result), cancel: async token => { calls.push(['cancel', token]); }, ...overrides};
  let active = authoring;
  const module = await load(() => active);
  const connection = module.connectGitHubExtensionSourceInstall({}, host, state => states.push(state),
    {pollMs: 1, readyPollMs: 10, onRecoveryRequired: error => recoveries.push(error)});
  t.after(() => connection.dispose());
  return {connection, host, result, states, calls, events, authoring, recoveries, replaceHost: value => { active = value; }};
}

test('source input accepts only repository identities or GitHub repository URLs', async () => {
  const {githubSourceRequest} = await load(() => null);
  assert.deepEqual(githubSourceRequest(' owner/repository ', ' feature/branch '), {repository: 'owner/repository', ref: 'feature/branch'});
  assert.deepEqual(githubSourceRequest('https://github.com/owner/repository/', ''), {repository: 'owner/repository', ref: 'HEAD'});
  for (const value of ['https://user:password@github.com/owner/repository', 'https://github.com/owner/repository?token=secret',
    'https://github.com/owner/repository/tree/main', 'https://other.test/owner/repository', '../private', 'file:///private']) {
    assert.throws(() => githubSourceRequest(value, 'main'), {code: 'GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE'});
  }
  for (const value of ['bad ref', 'x'.repeat(129), 123]) {
    assert.throws(() => githubSourceRequest('owner/repository', value), {code: 'GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE'});
  }
});

test('inspection does not add code; explicit addition uses the normal Loader and exact source bytes', async t => {
  const s = await setup(t);
  await s.connection.inspect('owner/repository', 'main');
  assert.equal(s.states.at(-1).phase, 'ready');
  assert.equal(s.calls.some(([name]) => name === 'add'), false);
  assert.equal('bytes' in s.states.at(-1).candidate, false);
  assert.equal(s.states.at(-1).candidate.metadata.banner, undefined);
  await s.connection.add();
  assert.equal(s.states.at(-1).phase, 'added');
  const request = s.calls.find(([name]) => name === 'add')[1];
  assert.equal(request.execution, 'sandboxed');
  assert.deepEqual(request.source, {type: 'embedded-file', url: `https://github.com/owner/repository/tree/${origin.commit}`});
  assert.equal(sha(request.bytes), s.result.sha256);
  assert.ok(s.calls.findIndex(([name]) => name === 'cancel') < s.calls.findIndex(([name]) => name === 'add'));
  assert.equal('authorized' in request, false);
  assert.equal('developmentBuild' in request, false);
  assert.equal(s.events.size, 0);
});

test('changed bytes, commits and prepared Loader identities cannot be applied', async t => {
  for (const mutate of [s => { s.result.files[0][1] = Buffer.from('modified'); },
    s => { s.result.source = {...origin, commit: 'b'.repeat(40)}; },
    s => { s.result.receipt = {...s.result.receipt, source: {...origin, repository: 'other/repository'}}; }]) {
    const s = await setup(t);
    await s.connection.inspect('owner/repository');
    mutate(s);
    await s.connection.add();
    assert.equal(s.states.at(-1).phase, 'error');
    assert.equal(s.calls.some(([name]) => name === 'add'), false);
  }
  const s = await setup(t, {}, async (_request, options) => {
    options.onPrepared({id: 'different', sha256: 'b'.repeat(64), execution: 'sandboxed', source: {type: 'embedded-file'}});
  });
  await s.connection.inspect('owner/repository');
  await s.connection.add();
  assert.equal(s.states.at(-1).error, 'GITHUB_EXTENSION_SOURCE_INVALID_RESULT');
});

test('cancelling before begin replies cancels only the returned owned job; busy does not cancel another job', async t => {
  let resolve;
  const s = await setup(t, {begin: () => new Promise(done => { resolve = done; })});
  const inspect = s.connection.inspect('owner/repository');
  const cancelled = s.connection.cancel();
  resolve({job, status: 'fetching'});
  await Promise.all([inspect, cancelled]);
  assert.deepEqual(s.calls, [['cancel', job]]);
  assert.equal(s.states.at(-1).phase, 'idle');
  const busy = await setup(t, {begin: async () => { throw Object.assign(new Error('busy'), {code: 'GITHUB_EXTENSION_SOURCE_BUSY'}); }});
  await busy.connection.inspect('owner/repository');
  assert.equal(busy.states.at(-1).error, 'GITHUB_EXTENSION_SOURCE_BUSY');
  assert.equal(busy.calls.length, 0);
});

test('tool and compiler failures retain their specific code through Electron error wrappers', async t => {
  for (const code of ['LOCAL_EXTENSION_SOURCE_BUSY', 'LOCAL_EXTENSION_SOURCE_TIMEOUT']) {
    const s = await setup(t, {begin: async () => { throw new Error('Error invoking remote method: Error: ' + code); }});
    await s.connection.inspect('owner/repository');
    assert.equal(s.states.at(-1).error, code);
  }
});

test('cancelling a build interrupts the backend before waiting for its completion', async t => {
  let reject;
  let started;
  const gate = new Promise(resolve => { started = resolve; });
  const s = await setup(t, {build: () => { started(); return new Promise((_resolve, fail) => { reject = fail; }); },
    cancel: async token => { assert.equal(token, job); reject(new Error('GITHUB_EXTENSION_SOURCE_CANCELLED')); }});
  const inspect = s.connection.inspect('owner/repository');
  await gate;
  await s.connection.cancel();
  await inspect;
  assert.equal(s.states.at(-1).phase, 'idle');
  assert.equal(s.calls.some(([name]) => name === 'add'), false);
});

test('project replacement, expiry and Loader denial discard candidates without installing', async t => {
  const s = await setup(t);
  await s.connection.inspect('owner/repository');
  s.events.get('replacement')();
  await s.connection.cancel('PROJECT_CHANGED');
  assert.equal(s.states.at(-1).error, 'PROJECT_CHANGED');
  const expired = await setup(t, {status: async () => { throw new Error('expired'); }});
  await expired.connection.inspect('owner/repository');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(expired.states.at(-1).error, 'GITHUB_EXTENSION_SOURCE_EXPIRED');
  const denied = await setup(t, {}, async () => { throw Object.assign(new Error('refused'), {code: 'TRUST_DENIED'}); });
  await denied.connection.inspect('owner/repository');
  await denied.connection.add();
  assert.equal(denied.states.at(-1).error, 'TRUST_DENIED');
  assert.equal(denied.states.at(-1).candidate, undefined);
});

test('a Loader recovery failure is handed to the host and stops further additions', async t => {
  const originalProject = new Uint8Array([1, 2, 3]);
  const error = Object.assign(new Error('recovery'), {code: 'PROJECT_RECOVERY_REQUIRED', originalProject});
  const s = await setup(t, {}, async () => { throw error; });
  await s.connection.inspect('owner/repository');
  await s.connection.add();
  assert.equal(s.states.at(-1).phase, 'recovery');
  assert.equal(s.recoveries[0].originalProject, originalProject);
  const before = s.calls.length;
  await s.connection.inspect('owner/repository');
  await s.connection.cancel();
  assert.equal(s.calls.length, before);
  assert.equal(s.states.at(-1).phase, 'recovery');
});

test('a replaced Loader host cannot install a previously inspected candidate', async t => {
  const s = await setup(t);
  await s.connection.inspect('owner/repository');
  s.replaceHost({...s.authoring});
  await s.connection.add();
  assert.equal(s.states.at(-1).error, 'PROJECT_CHANGED');
  assert.equal(s.calls.some(([name]) => name === 'add'), false);
  assert.deepEqual(s.calls.filter(([name]) => name === 'cancel'), [['cancel', job]]);
});

test('tool capacity is checked before input and cannot replace a candidate with a late idle state', async t => {
  const info = {formatVersion: 1, kind: 'bundled', payloadBytes: 22000000,
    additionalRuntimeDownloadBytes: 0, cacheBytes: 0, temporaryDiskBytes: 0, path: '/private/compiler'};
  const s = await setup(t, {environment: async () => info});
  await s.connection.describe();
  assert.equal(s.states.at(-1).phase, 'idle');
  assert.equal(s.states.at(-1).environment.payloadBytes, 22000000);
  assert.equal('path' in s.states.at(-1).environment, false);
  assert.equal(s.calls.length, 0);
  await s.connection.inspect('owner/repository');
  assert.equal(s.states.at(-1).environment.cacheBytes, 0);
  let complete;
  const late = await setup(t, {environment: () => new Promise(resolve => { complete = resolve; })});
  const description = late.connection.describe();
  await late.connection.inspect('owner/repository');
  complete(info); await description;
  assert.equal(late.states.at(-1).phase, 'ready');
  const invalid = await setup(t, {environment: async () => ({...info, payloadBytes: -1})});
  await invalid.connection.describe();
  assert.equal(invalid.states.at(-1).phase, 'error');
  assert.equal(invalid.states.at(-1).environment, undefined);
});

test('a capable Loader receives the verified receipt and four private artifacts without leaking them into UI state', async t => {
  const s = await setup(t);
  s.authoring.supportsSourceBuildRecords = true;
  await s.connection.inspect('owner/repository');
  assert.equal(s.states.at(-1).candidate.buildRecord, true);
  assert.equal('build' in s.states.at(-1).candidate, false);
  await s.connection.add();
  assert.equal(s.states.at(-1).phase, 'added');
  const request = s.calls.find(([name]) => name === 'add')[1];
  assert.deepEqual(request.build.receipt, s.result.receipt);
  assert.equal(request.build.files.length, 4);
  for (const [name, bytes] of request.build.files) assert.equal(sha(bytes), request.build.receipt.outputs[name]);
  const changed = await setup(t, {}, async (request, options) => options.onPrepared({id: request.id, sha256: sha(request.bytes),
    execution: request.execution, source: request.source, build: {receipt: {}, artifacts: []}}));
  changed.authoring.supportsSourceBuildRecords = true;
  await changed.connection.inspect('owner/repository');
  await changed.connection.add();
  assert.equal(changed.states.at(-1).error, 'GITHUB_EXTENSION_SOURCE_INVALID_RESULT');
  const replaced = await setup(t);
  replaced.authoring.supportsSourceBuildRecords = true;
  await replaced.connection.inspect('owner/repository');
  replaced.result.receipt.snapshotSHA256 = 'd'.repeat(64);
  await replaced.connection.add();
  assert.equal(replaced.states.at(-1).error, 'PROJECT_CHANGED');
  assert.equal(replaced.calls.some(([name]) => name === 'add'), false);
});

test('the input and confirmation screen renders both locales without granting permission', async () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  const filename = path.join(root, 'github-extension-source-dialog.jsx');
  const {code} = transformSync(readFileSync(filename, 'utf8'), {filename, configFile: false, babelrc: false,
    presets: [[require.resolve('@babel/preset-env'), {targets: {node: 'current'}, modules: 'commonjs'}], require.resolve('@babel/preset-react')]});
  const source = await import('../src-renderer-webpack/editor/gui/source-build-feedback.mjs');
  const imports = {react: React, 'scratch-gui/src/components/modal/modal.jsx': ({children}) => React.createElement('section', null, children),
    '@kubohiroya/turbowarp-extension-security-dialog/react': {ExtensionRow: ({metadata, details, children}) =>
      React.createElement('li', null, metadata.name, details, children)},
    '@kubohiroya/turbowarp-extension-security-dialog/project-review.css': {}, './desktop-settings-menu.css': {},
    './source-build-feedback.mjs': source};
  const module = {exports: {}};
  new Function('require', 'module', 'exports', code)(name => {
    assert.ok(Object.hasOwn(imports, name), name); return imports[name];
  }, module, module.exports);
  const connection = {inspect: () => assert.fail('Rendering must not fetch'), add: () => assert.fail('Rendering must not authorize'),
    clearTools: () => assert.fail('Rendering must not delete tools'), cancel: async () => {}};
  for (const locale of ['ja', 'en']) {
    const render = state => renderToStaticMarkup(React.createElement(module.exports.GitHubExtensionSourceDialog,
      {locale, state, connection, onClose() {}}));
    const withRuntime = render({phase: 'idle', environment: {kind: 'on-demand', state: 'required',
      payloadBytes: 100000000, toolDownloadBytes: 1048576, additionalRuntimeDownloadBytes: 2097152, cacheBytes: 0}});
    assert.ok(withRuntime.includes('3.0 MiB'));
    const input = render({phase: 'idle', environment: {payloadBytes: 22000000, additionalRuntimeDownloadBytes: 0, cacheBytes: 0}});
    assert.ok(input.includes('owner/repo'));
    assert.ok(input.includes(locale === 'ja' ? '共有ビルドツール' : 'Shared build tools'));
    assert.ok(input.includes('0 B'));
    const tools = render({phase: 'idle', environment: {kind: 'on-demand', state: 'ready',
      payloadBytes: 23000000, additionalRuntimeDownloadBytes: 0, cacheBytes: 23000000, temporaryDiskBytes: 32000000}});
    assert.ok(tools.includes(locale === 'ja' ? '取得済みツールを削除' : 'Delete Downloaded Tools'));
    assert.ok(tools.includes(locale === 'ja' ? 'ファイルの容量上限' : 'file size limit'));
    assert.ok(render({phase: 'error', error: 'GITHUB_EXTENSION_SOURCE_RATE_LIMIT'}).includes(locale === 'ja' ? '取得回数の上限' : 'request limit'));
    assert.ok(render({phase: 'error', error: 'TIMEOUT'}).includes(locale === 'ja' ? '確認の待ち時間' : 'confirmation'));
    const markup = render({phase: 'ready', candidate: {id: 'fixture', source: origin, sha256: 'b'.repeat(64), metadata: {name: 'Fixture'}}});
    assert.ok(markup.includes(origin.commit));
    assert.ok(markup.includes(locale === 'ja' ? '作品への追加・実行許可を確認' : 'Review Addition and Execution Permission'));
    assert.ok(markup.includes(locale === 'ja' ? 'サンドボックス内' : 'Runs in the sandbox'));
    assert.ok(render({phase: 'recovery', error: 'PROJECT_RECOVERY_REQUIRED'}).includes('disabled=""'));
  }
});

test('the standard renderer builds the source controller without Plus-only packages', async t => {
  const {mkdtemp, rm} = require('node:fs/promises');
  const {tmpdir} = require('node:os');
  const webpack = require('webpack');
  const directory = await mkdtemp(path.join(tmpdir(), 'github-source-renderer-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const stats = await new Promise((resolve, reject) => {
    webpack({mode: 'development', devtool: false, target: 'web',
      entry: path.join(root, 'github-extension-source-install.js'),
      output: {path: directory, filename: 'controller.js', hashFunction: 'sha256'},
      resolve: {modules: []},
      module: {rules: [{test: /\.js$/u, include: root, loader: require.resolve('babel-loader'),
        options: {configFile: false, babelrc: false, presets: [require.resolve('@babel/preset-env')]}}]}
    }, (error, result) => error ? reject(error) : resolve(result));
  });
  assert.equal(stats.hasErrors(), false, JSON.stringify(stats.toJson({all: false, errors: true}).errors));
  assert.ok([...stats.compilation.fileDependencies].includes(path.join(root, 'extension-source-metadata.js')));
});

test('the controller checks the combined runtime download and clears both counters after acquisition', async t => {
  const info = {formatVersion: 1, kind: 'on-demand', state: 'required', payloadBytes: 100 * 1024 * 1024,
    toolDownloadBytes: 32 * 1024 * 1024, additionalRuntimeDownloadBytes: 32 * 1024 * 1024, cacheBytes: 0, temporaryDiskBytes: 0};
  const s = await setup(t, {environment: async () => info});
  await s.connection.describe(); assert.equal(s.states.at(-1).phase, 'idle');
  await s.connection.inspect('owner/repository');
  assert.equal(s.states.at(-1).environment.toolDownloadBytes, 0);
  assert.equal(s.states.at(-1).environment.additionalRuntimeDownloadBytes, 0);
  const invalid = await setup(t, {environment: async () => ({...info, additionalRuntimeDownloadBytes: info.additionalRuntimeDownloadBytes + 1})});
  await invalid.connection.describe(); assert.equal(invalid.states.at(-1).phase, 'error');
});
