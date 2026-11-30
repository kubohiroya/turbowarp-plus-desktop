import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, realpath, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {FuseState, FuseV1Options, getCurrentFuseWire} from '@electron/fuses';
import {recipe} from './patch-windows-offline-runtime.mjs';

assert.equal(process.platform, 'win32'); assert.equal(process.arch, 'x64');
assert.equal(process.argv.length, 3, 'Usage: verify-windows-offline-runtime.mjs <locally built offline node.exe>');
const root = path.resolve(import.meta.dirname, '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const output = path.join(root, 'dist/native-source-evidence'); await mkdir(output, {recursive: true});
const build = JSON.parse(await readFile(path.join(output, 'windows-offline-build.json'), 'utf8'));
assert.equal(build.sourceCommit, recipe.sourceCommit); assert.deepEqual(build.sourceFiles, recipe.sourceFiles);
const runtime = await realpath(process.argv[2]);
const binary = await readFile(runtime);
const image = JSON.parse(await readFile(path.join(output, 'windows-offline-image.json'), 'utf8'));
assert.equal(sha256(binary), image.runtimeSHA256); assert.equal(image.subsystem, 2);
assert.equal(image.codeAndDataUnchanged, true);
assert.equal(binary.toString('ascii', 0, 2), 'MZ');
const pe = binary.readUInt32LE(0x3c); assert.equal(binary.readUInt32LE(pe), 0x4550);
assert.equal(binary.readUInt16LE(pe + 4), 0x8664, 'The prototype is a native x64 Windows executable');
const require = createRequire(import.meta.url);
const electron = require('electron');
assert.equal((await getCurrentFuseWire(electron))[FuseV1Options.RunAsNode], FuseState.ENABLE,
  'Check the actual test host before any headless Electron launch');
const tools = path.join(root, 'dist-standard-extension-tools/x64');
const helper = path.join(tools, 'source-sandbox.exe');
const directory = path.join(root, 'dist/native-test-tools'); await mkdir(directory, {recursive: true});
const registryProbe = path.join(directory, 'windows-registry-probe.exe');
execFileSync('cl.exe', ['/nologo', '/std:c17', '/O2', '/GS-', '/Zl', '/W4', '/WX',
  path.join(root, 'test/fixtures/windows-registry-probe.c'), '/Fe:' + registryProbe, '/Fo:' + registryProbe + '.obj',
  '/link', '/NODEFAULTLIB', '/ENTRY:probe_entry', '/SUBSYSTEM:WINDOWS', 'kernel32.lib', 'advapi32.lib'],
{cwd: root, stdio: 'inherit'});
const diagnosticWorker = path.join(directory, 'probe.cjs'); await writeFile(diagnosticWorker, '');
const entropyProbe = (command, args) => {
  const result = spawnSync(command, args, {input: 'rng\n', env: {SystemRoot: process.env.SystemRoot},
    encoding: 'utf8', timeout: 5000, maxBuffer: 4096, windowsHide: true});
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
};
const entropy = {unconfined: entropyProbe(registryProbe, ['--inspect']),
  isolated: entropyProbe(helper, [registryProbe, directory, diagnosticWorker, String(process.pid), '3000', String(256 * 1024 * 1024)])};
await writeFile(path.join(output, 'windows-offline-entropy.json'), JSON.stringify(entropy, null, 2) + '\n');
console.log(JSON.stringify({entropyDiagnostic: entropy}));
assert.equal(entropy.unconfined.appContainer, 0); assert.equal(entropy.isolated.appContainer, 1);
assert.equal(entropy.isolated.lpac, 1); assert.equal(entropy.isolated.capabilityCount, 0);
assert.equal(entropy.unconfined.bcryptStatus, 0); assert.equal(entropy.isolated.bcryptStatus, 0);
const probe = spawnSync(helper, ['--offline-runtime', '--probe', runtime],
  {env: {}, timeout: 5000, maxBuffer: 4096, windowsHide: true});
await writeFile(path.join(output, 'windows-offline-startup.json'), JSON.stringify({
  prototype: true, runtime: {recipe: recipe.recipe, node: recipe.nodeVersion, bytes: binary.length, sha256: sha256(binary)}, image,
  status: probe.status, error: probe.error?.code, stdout: probe.stdout?.toString(), stderr: probe.stderr?.toString(),
  capabilities: [], nsisEligible: false
}, null, 2) + '\n');
assert.ifError(probe.error); assert.equal(probe.status, 0, probe.stderr?.toString());
assert.ok(probe.stdout.equals(Buffer.from('READY\n')), 'Actual zero-capability LPAC startup must succeed');

const template = process.env.TW_PLUS_SOURCE_PRODUCT_TEMPLATE;
assert.ok(template, 'Set the fixed Template Git checkout');
const commit = '13ff059a303963e583ca1d7a7f06ca158d05ae71';
const git = (...args) => execFileSync('git', args, {cwd: template, maxBuffer: 8 * 1024 * 1024});
assert.equal(git('rev-parse', commit + '^{commit}').toString().trim(), commit);
const files = git('ls-tree', '-r', '--name-only', commit).toString().split('\n').filter(name =>
  ['package.json', 'extension-build.json', 'pnpm-lock.yaml'].includes(name) || /^src\/.*\.(?:ts|js|json)$/u.test(name));
const fixture = path.join(output, 'offline-template.json');
await writeFile(fixture, JSON.stringify({source: {kind: 'github', repository: 'kubohiroya/turbowarp-extension-template', commit},
  files: files.map(name => [name, git('show', commit + ':' + name).toString('base64')])}) + '\n');
const environment = {...process.env, ELECTRON_RUN_AS_NODE: '1', TW_PLUS_SOURCE_BUILD_REQUIRED: '1',
  TW_PLUS_SOURCE_BUILD_ELECTRON: electron, TW_PLUS_SOURCE_BUILD_OFFLINE_RUNTIME: runtime,
  TW_PLUS_SOURCE_BUILD_REGISTRY_PROBE: registryProbe, TW_PLUS_SOURCE_BUILD_TEMPLATE: fixture,
  TW_PLUS_SOURCE_BUILD_EVIDENCE: path.join(output, 'windows-offline')};
delete environment.NODE_TEST_CONTEXT;
// Do not accidentally import packaged-product overrides into this source-only experiment.
delete environment.TW_PLUS_SOURCE_BUILD_RESOURCES; delete environment.TW_PLUS_SOURCE_BUILD_APP_ASAR;
const acceptance = spawnSync(electron, ['--test', '--test-reporter=tap',
  'test/windows-offline-runtime.test.js', 'test/windows-source-registry.test.js'],
{cwd: root, env: environment, stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000,
  maxBuffer: 2 * 1024 * 1024, windowsHide: true});
const transcript = acceptance.stdout?.toString() || ''; process.stdout.write(transcript);
await writeFile(path.join(output, 'windows-offline.tap'), transcript);
const count = name => Number([...transcript.matchAll(new RegExp('^# ' + name + ' (\\d+)$', 'gmu'))].at(-1)?.[1]);
const summary = {passed: count('pass'), failed: count('fail'), skipped: count('skipped')};
await writeFile(path.join(output, 'windows-offline-summary.json'), JSON.stringify({
  prototype: true, build, image, runtimeSHA256: sha256(binary), runtimeBytes: binary.length,
  fitsExistingSingleFileLimit: binary.length <= 64 * 1024 * 1024, summary,
  productCacheIntegrationVerified: false, finalDistributionVerified: false, nsisEligible: false
}, null, 2) + '\n');
assert.ifError(acceptance.error); assert.equal(acceptance.status, 0, 'The offline runtime denial/compiler experiment failed');
assert.equal(summary.passed, 7); assert.equal(summary.failed, 0); assert.equal(summary.skipped, 0);
const registry = JSON.parse(await readFile(path.join(output, 'windows-offline-registry.json'), 'utf8'));
assert.equal(registry.operations.appContainer, 1); assert.equal(registry.operations.lpac, 1);
assert.equal(registry.operations.capabilityCount, 0);
for (const name of ['privateRead', 'privateWrite', 'persistentEnvironmentRead']) assert.ok([2, 3, 5].includes(registry.operations[name]));
// A successful prototype is deliberately insufficient to start final NSIS acceptance.
