import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {FuseState, FuseV1Options, getCurrentFuseWire} from '@electron/fuses';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const executable = process.env.TW_PLUS_SOURCE_BUILD_ELECTRON || require('electron');
assert.equal((await getCurrentFuseWire(executable))[FuseV1Options.RunAsNode], FuseState.ENABLE,
  'Refuse to launch a runtime which cannot guarantee headless Node mode');
const template = process.env.TW_PLUS_SOURCE_PRODUCT_TEMPLATE;
assert.ok(template, 'Set the fixed Template Git checkout');
const commit = '13ff059a303963e583ca1d7a7f06ca158d05ae71';
const git = (...args) => execFileSync('git', args, {cwd: template, maxBuffer: 8 * 1024 * 1024});
assert.equal(git('rev-parse', commit + '^{commit}').toString().trim(), commit);
const files = git('ls-tree', '-r', '--name-only', commit).toString().split('\n').filter(name =>
  ['package.json', 'extension-build.json', 'pnpm-lock.yaml'].includes(name) || /^src\/.*\.(?:ts|js|json)$/u.test(name));
const output = path.join(root, 'dist/native-source-evidence'); await mkdir(output, {recursive: true});
const fixture = path.join(output, 'template.json');
await writeFile(fixture, JSON.stringify({source: {kind: 'github', repository: 'kubohiroya/turbowarp-extension-template', commit},
  files: files.map(name => [name, git('show', commit + ':' + name).toString('base64')])}) + '\n');
const descriptor = JSON.parse(await readFile(path.join(root, 'dist-standard-extension-tools', process.arch, 'descriptor.json'), 'utf8'));
assert.equal(descriptor.lock.platform, process.platform); assert.equal(descriptor.lock.arch, process.arch);
if (process.platform === 'win32') {
  const resources = process.env.TW_PLUS_SOURCE_BUILD_RESOURCES;
  const helper = path.join(resources || path.join(root, 'dist-standard-extension-tools'),
    ...(resources ? ['standard-extension-tools'] : []), process.arch, 'source-sandbox.exe');
  const probe = spawnSync(helper, ['--probe', path.join(path.dirname(helper), 'source-runtime-probe.exe')],
    {env: {}, timeout: 3000, maxBuffer: 4096, windowsHide: true});
  const available = !probe.error && probe.status === 0 && probe.stdout.equals(Buffer.from('READY\n'));
  const moduleRoot = process.env.TW_PLUS_SOURCE_BUILD_APP_ASAR || root;
  const options = {isPackaged: Boolean(resources), resources, executable, cacheDirectory: path.join(output, 'availability-cache')};
  // Electron itself resolves the final app.asar; the system Node cannot read packaged modules.
  const factory = JSON.parse(execFileSync(executable, ['-e', `
    let downloads=0;
    const {createStandardExtensionBuilder}=require(${JSON.stringify(path.join(moduleRoot, 'src-main/standard-extension-source-build'))});
    const builder=createStandardExtensionBuilder({...${JSON.stringify(options)},fetchTools:async()=>{downloads++;throw Error('Unexpected tool download')}});
    console.log(JSON.stringify({available:Boolean(builder),downloads}));
  `], {env: {ELECTRON_RUN_AS_NODE: '1', TW_PLUS_DESKTOP_RENDERER: '0', TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD: '1'}, encoding: 'utf8', timeout: 5000, maxBuffer: 4096, windowsHide: true}));
  assert.equal(factory.available, available, 'A runtime which cannot start within LPAC must not expose a source capability');
  assert.equal(factory.downloads, 0, 'Availability must not fetch the compiler');
  const evidence = {platform: process.platform, arch: process.arch, available, capabilityMatchesRuntime: true,
    toolDownloads: factory.downloads, status: probe.status, error: probe.error?.code,
    stderr: probe.stderr?.toString().slice(0, 4096)};
  await writeFile(path.join(output, 'native-availability.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
}
const environment = {...process.env, ELECTRON_RUN_AS_NODE: '1', TW_PLUS_DESKTOP_RENDERER: '0', TW_PLUS_SOURCE_BUILD_ELECTRON: executable,
  TW_PLUS_SOURCE_BUILD_REQUIRED: '1', TW_PLUS_SOURCE_BUILD_TEMPLATE: fixture,
  TW_PLUS_SOURCE_BUILD_EVIDENCE: path.join(output, 'native')};
delete environment.NODE_TEST_CONTEXT;
const testFiles = ['test/native-source-sandbox.test.js'];
if (process.platform === 'win32') {
  const directory = path.join(root, 'dist/native-test-tools'); await mkdir(directory, {recursive: true});
  const probe = path.join(directory, 'windows-registry-probe.exe');
  execFileSync('cl.exe', ['/nologo', '/std:c17', '/O2', '/GS-', '/Zl', '/W4', '/WX',
    path.join(root, 'test/fixtures/windows-registry-probe.c'), '/Fe:' + probe, '/Fo:' + probe + '.obj',
    '/link', '/NODEFAULTLIB', '/ENTRY:probe_entry', '/SUBSYSTEM:WINDOWS', 'kernel32.lib', 'advapi32.lib'], {cwd: root, stdio: 'inherit'});
  environment.TW_PLUS_SOURCE_BUILD_REGISTRY_PROBE = probe;
  environment.TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD = '1';
  environment.TW_PLUS_SOURCE_BUILD_OFFLINE_RUNTIME = path.join(root, 'dist-standard-extension-compiler', process.arch, 'runtime/node.exe');
  testFiles.push('test/windows-source-registry.test.js');
}
const acceptance = spawnSync(executable, ['--test', '--test-reporter=tap', ...testFiles],
  {cwd: root, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 2 * 1024 * 1024, timeout: 180_000,
    env: environment});
const transcript = acceptance.stdout?.toString() || '';
process.stdout.write(transcript);
assert.ifError(acceptance.error);
const count = name => Number([...transcript.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gmu'))].at(-1)?.[1]);
const summary = {passed: count('pass'), failed: count('fail'), skipped: count('skipped')};
await writeFile(path.join(output, 'native-summary.json'), JSON.stringify(summary, null, 2) + '\n');
assert.equal(acceptance.status, 0, 'Native source acceptance failed');
assert.ok(summary.passed >= (process.platform === 'win32' ? 7 : 5)); assert.equal(summary.failed, 0); assert.equal(summary.skipped, 0);
