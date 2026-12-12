const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {promisify} = require('node:util');

test('hidden sandboxed Editor frames keep development tokens and root changes isolated',
  {timeout: 30_000}, async t => {
    const binary = process.env.TW_PLUS_BOUNDARY_ELECTRON || require('electron');
    const root = await fs.mkdtemp(path.join(tmpdir(), 'tw-development-ipc-'));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const env = {...process.env};
    for (const name of ['ELECTRON_RUN_AS_NODE', 'TW_PLUS_NATIVE_INPUT', 'E2E_HEADED', 'E2E_NATIVE']) delete env[name];
    const {stdout} = await promisify(execFile)(binary,
      [path.join(__dirname, 'fixtures/development-boundary-main.cjs'), root],
      {env, timeout: 25_000, maxBuffer: 1024 * 1024});
    const line = stdout.split('\n').find(value => value.startsWith('DEVELOPMENT_BOUNDARY_RESULT '));
    assert.ok(line, stdout);
    const result = JSON.parse(line.slice('DEVELOPMENT_BOUNDARY_RESULT '.length));
    assert.equal(result.sourceNavigationValidated, true);
    assert.equal(result.noIDEProcessLaunched, true);
    assert.equal(result.windowsHidden, true);
    assert.equal(result.sandboxEnabled, true);
    assert.equal(result.contextIsolation, true);
    assert.equal(result.crossWindowTokensDenied, true);
    assert.equal(result.invalidDiagnosticsDenied, true);
    assert.equal(result.replacedRootStopped, true);
    assert.equal(result.noReplacementBuildDelivered, true);
    assert.equal(result.navigationRevokedAuthority, true);
    t.diagnostic(`actual Electron ${result.electron}; hidden windows, no OS input`);
  });
