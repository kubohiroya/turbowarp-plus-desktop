const assert = require('node:assert/strict');
const {test} = require('node:test');
const {validateRuntime, verifyRuntimeEnvironment} = require('../src-main/standard-extension-runtime');

const fixture = () => ({platform: 'win32', arch: 'x64', electronVersion: '43.8.4', runtime: {
  kind: 'windows-offline-node-v1', nodeVersion: '24.22.1', sourceCommit: 'ce7aaf1cee78b8cf0ce17364260535c418d3ed26',
  file: 'runtime/node.exe', sha256: 'a'.repeat(64), buildSHA256: 'b'.repeat(64)
}, files: [{file: 'runtime/node.exe', size: 1024, sha256: 'a'.repeat(64)},
  {file: 'runtime/build.json', size: 1024, sha256: 'b'.repeat(64)}, {file: 'runtime/LICENSE', size: 1024, sha256: 'c'.repeat(64)}]});

test('only the fixed Windows runtime closure and its actual identity can satisfy the product descriptor', () => {
  const lock = fixture(); assert.equal(validateRuntime(lock).file, 'runtime/node.exe');
  verifyRuntimeEnvironment({node: '24.22.1', platform: 'win32', arch: 'x64'}, lock);
  for (const change of [x => { x.runtime.file = '../node.exe'; }, x => { x.runtime.nodeVersion = '26.0.0'; },
    x => { x.runtime.sourceCommit = 'a'.repeat(40); }, x => { x.runtime.capabilities = ['registryRead']; },
    x => { x.platform = 'linux'; }, x => { x.files[0].size = 64 * 1024 * 1024 + 1; },
    x => { delete x.files[0].size; }, x => { x.files[0].size = 1.5; },
    x => { x.files[0].sha256 = 'd'.repeat(64); }, x => { x.runtime.buildSHA256 = 'd'.repeat(64); },
    x => { x.files.pop(); }]) {
    const invalid = structuredClone(lock); change(invalid);
    assert.throws(() => validateRuntime(invalid), {code: 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE'});
  }
  for (const env of [{node: '26.0.0', platform: 'win32', arch: 'x64'},
    {node: '24.22.1', electron: '43.8.4', platform: 'win32', arch: 'x64'},
    {node: '24.22.1', platform: 'win32', arch: 'arm64'}]) {
    assert.throws(() => verifyRuntimeEnvironment(env, lock), {code: 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE'});
  }
  verifyRuntimeEnvironment({electron: '43.8.4', platform: 'darwin', arch: 'arm64'},
    {electronVersion: '43.8.4', platform: 'darwin', arch: 'arm64'});
});

test('the Windows product rollout is fixed at startup and disabled unless explicitly enabled', () => {
  const {execFileSync} = require('node:child_process');
  const filename = require.resolve('../config/feature-flags');
  for (const [value, expected] of [[undefined, false], ['0', false], ['1', true]]) {
    const env = {...process.env, TW_PLUS_DESKTOP_RENDERER: '0'};
    delete env.TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD;
    if (value !== undefined) env.TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD = value;
    const actual = execFileSync(process.execPath, ['-e',
      `const flags = require(${JSON.stringify(filename)}); process.env.TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD = '1'; console.log(flags.windowsOfflineSourceBuild);`], {env, encoding: 'utf8'}).trim();
    assert.equal(actual, String(expected));
  }
});
