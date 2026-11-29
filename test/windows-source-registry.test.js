const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

test('the Windows LPAC token cannot read private registry credentials or persistent user environment',
  {timeout: 15_000}, async t => {
    assert.equal(process.platform, 'win32');
    const probe = process.env.TW_PLUS_SOURCE_BUILD_REGISTRY_PROBE;
    assert.ok(probe, 'Compile the native registry fixture before selecting this acceptance test');
    const id = randomUUID();
    const run = (command, args, input) => {
      const result = spawnSync(command, args, {input, env: {SystemRoot: process.env.SystemRoot}, encoding: 'utf8',
        timeout: 5000, maxBuffer: 4096, windowsHide: true});
      assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const user = run(probe, ['--create', id]);
    t.after(() => run(probe, ['--delete', id]));
    assert.match(user, /^S-1-[0-9-]+$/u);
    const input = id + '\n' + user + '\n';
    const baseline = JSON.parse(run(probe, ['--inspect'], input));
    assert.equal(baseline.appContainer, 0); assert.equal(baseline.lpac, 0);
    assert.equal(baseline.privateRead, 0); assert.equal(baseline.privateWrite, 0);
    assert.equal(baseline.persistentEnvironmentRead, 0, 'The unconfined oracle must be able to open the host key');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-registry-boundary-')));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const worker = path.join(root, 'probe.cjs'); await fs.writeFile(worker, '');
    const sandboxProbe = path.join(root, 'registry-probe.exe'); await fs.copyFile(probe, sandboxProbe);
    const tools = process.env.TW_PLUS_SOURCE_BUILD_RESOURCES ?
      path.join(process.env.TW_PLUS_SOURCE_BUILD_RESOURCES, 'standard-extension-tools', process.arch) :
      path.resolve(__dirname, '../dist-standard-extension-tools', process.arch);
    const result = JSON.parse(run(path.join(tools, 'source-sandbox.exe'),
      [sandboxProbe, root, worker, String(process.pid), '3000', String(256 * 1024 * 1024)], input));
    t.diagnostic(JSON.stringify({operations: result, positiveOracle: true, actualCredentialValuesRead: false}));
    if (process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE) await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-registry.json',
      JSON.stringify({operations: result, positiveOracle: true, actualCredentialValuesRead: false}, null, 2) + '\n');
    assert.equal(result.appContainer, 1); assert.equal(result.lpac, 1);
    assert.equal(result.capabilityCount, 0); assert.equal(result.onlyRegistryRead, 0);
    for (const name of ['privateRead', 'privateWrite', 'persistentEnvironmentRead']) {
      assert.ok([2, 3, 5].includes(result[name]), name + ' must be denied, with a positive unconfined oracle');
    }
  });
