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
  const helper = path.join(root, 'dist-standard-extension-tools', process.arch, 'source-sandbox.exe');
  const probe = spawnSync(helper, ['--probe', executable],
    {env: {}, timeout: 3000, maxBuffer: 4096, windowsHide: true});
  const available = !probe.error && probe.status === 0 && probe.stdout.equals(Buffer.from('READY\n'));
  let downloads = 0;
  const {createStandardExtensionBuilder} = require('../src-main/standard-extension-source-build');
  const builder = createStandardExtensionBuilder({isPackaged: false, executable,
    cacheDirectory: path.join(output, 'availability-cache'), fetchTools: async () => { downloads++; throw new Error('Unexpected tool download'); }});
  assert.equal(Boolean(builder), available, 'A runtime which cannot start within LPAC must not expose a source capability');
  assert.equal(downloads, 0, 'Availability must not fetch the compiler');
  const evidence = {platform: process.platform, arch: process.arch, available, capabilityMatchesRuntime: true,
    toolDownloads: downloads, status: probe.status, error: probe.error?.code,
    stderr: probe.stderr?.toString().slice(0, 4096)};
  await writeFile(path.join(output, 'native-availability.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
}
const environment = {...process.env, ELECTRON_RUN_AS_NODE: '1', TW_PLUS_SOURCE_BUILD_ELECTRON: executable,
  TW_PLUS_SOURCE_BUILD_REQUIRED: '1', TW_PLUS_SOURCE_BUILD_TEMPLATE: fixture,
  TW_PLUS_SOURCE_BUILD_EVIDENCE: path.join(output, 'native')};
delete environment.NODE_TEST_CONTEXT;
const acceptance = spawnSync(executable, ['--test', '--test-reporter=tap', 'test/native-source-sandbox.test.js'],
  {cwd: root, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 2 * 1024 * 1024, timeout: 180_000,
    env: environment});
const transcript = acceptance.stdout?.toString() || '';
process.stdout.write(transcript);
assert.ifError(acceptance.error);
const count = name => Number([...transcript.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gmu'))].at(-1)?.[1]);
const summary = {passed: count('pass'), failed: count('fail'), skipped: count('skipped')};
await writeFile(path.join(output, 'native-summary.json'), JSON.stringify(summary, null, 2) + '\n');
assert.equal(acceptance.status, 0, 'Native source acceptance failed');
assert.ok(summary.passed >= 5); assert.equal(summary.failed, 0); assert.equal(summary.skipped, 0);
