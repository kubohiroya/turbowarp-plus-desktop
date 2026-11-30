const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');
const {runSourceWorker} = require('../src-main/standard-extension-source-build');
const registerBoundaries = require('./helpers/native-source-boundaries');

// Explicit selection only: the ordinary product tests keep using Electron.
const executable = process.env.TW_PLUS_SOURCE_BUILD_OFFLINE_RUNTIME;
const selected = Boolean(executable);
if (selected) registerBoundaries({workerExecutable: executable, offlineRuntime: true});

if (selected) require('./helpers/windows-runtime-entropy')({executable,
  helper: path.resolve(__dirname, '../dist-standard-extension-tools/x64/source-sandbox.exe')});

test('the experimental offline runtime compiles the fixed Template to the four golden outputs',
  {skip: !selected, timeout: 30_000}, async t => {
    assert.equal(process.platform, 'win32'); assert.equal(process.arch, 'x64');
    const root = path.resolve(__dirname, '..');
    const tools = path.join(root, 'dist-standard-extension-tools/x64');
    const fixture = JSON.parse(await fs.readFile(process.env.TW_PLUS_SOURCE_BUILD_TEMPLATE, 'utf8'));
    assert.equal(fixture.source.commit, '13ff059a303963e583ca1d7a7f06ca158d05ae71');
    const result = await runSourceWorker({executable, offlineRuntime: true,
      worker: path.join(root, 'dist-standard-extension-compiler/x64/worker.mjs'),
      helper: path.join(tools, 'source-sandbox.exe')}, JSON.stringify(fixture.files), new AbortController().signal,
    {diagnostics: value => t.diagnostic(JSON.stringify(value))});
    assert.equal(result.environment.node, '24.22.1'); assert.equal(result.environment.electron, undefined);
    assert.equal(result.environment.platform, 'win32'); assert.equal(result.environment.arch, 'x64');
    const outputs = Object.fromEntries([...result.files].map(([file, bytes]) =>
      [file, createHash('sha256').update(bytes).digest('hex')]));
    assert.deepEqual(outputs, {
      'example-extension.js': '6c77149bb4d28879c64bf98c12a9110afba1887bbb5892129e17d68da8b7e0e6',
      'extension-manifest.json': '0e1dae3ad294b491feeb1f3ca7b8b9fa60e1eb794547e1040b3f39d8ce905b0d',
      'example-extension.js.map': 'ebbe4075a87d6e0c88c62d98b35599373162e988c2b97c85d78a33d6c721b326',
      'extension-development.json': '057c89feee50d19f7dc8ec716e7e43b9daf586006505ce5b85a8849aa04915e7'
    });
    await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-compiler.json', JSON.stringify({
      prototype: true, environment: result.environment, outputs,
      cacheIntegrationVerified: false, nsisEligible: false
    }, null, 2) + '\n');
  });
