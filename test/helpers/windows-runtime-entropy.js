const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {runSourceWorker} = require(path.join(process.env.TW_PLUS_SOURCE_BUILD_APP_ASAR || path.resolve(__dirname, '../..'),
  'src-main/standard-extension-source-build'));

module.exports = function registerEntropy ({executable, helper}) {
  test('the offline LPAC runtime retains working cryptographic entropy',
    {timeout: 10_000}, async t => {
      assert.equal(process.platform, 'win32');
      const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-offline-entropy-')));
      t.after(() => fs.rm(directory, {recursive: true, force: true}));
      const worker = path.join(directory, 'entropy.cjs');
      await fs.writeFile(worker, `
        const {randomBytes}=require('node:crypto');
        const first=randomBytes(64),second=randomBytes(64);
        const ready=!first.equals(second)&&first.some(byte=>byte!==0)&&second.some(byte=>byte!==0);
        console.log(JSON.stringify({formatVersion:1,files:[['result',Buffer.from(JSON.stringify({ready})).toString('base64')],['a',''],['b',''],['c','']]}));
      `);
      const result = await runSourceWorker({executable, offlineRuntime: true, worker,
        helper},
      '[]', new AbortController().signal, {diagnostics: value => t.diagnostic(JSON.stringify(value))});
      assert.deepEqual(JSON.parse(result.files.get('result')), {ready: true});
      await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-runtime-entropy.json', JSON.stringify({
        cryptographicGenerationSucceeded: true, differentNonzeroBlocks: true, generatedBytesReturned: false
      }, null, 2) + '\n');
    });
};
