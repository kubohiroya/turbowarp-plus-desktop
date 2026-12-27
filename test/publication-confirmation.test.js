const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {promisify} = require('node:util');

test('hidden Desktop confirmation shows the actual publication scope and cancels safely', async t => {
  const data = await fs.mkdtemp(path.join(tmpdir(), 'tw-publication-confirm-'));
  t.after(() => fs.rm(data, {recursive: true, force: true}));
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  await promisify(execFile)(require('electron'), [path.join(__dirname, 'fixtures/publication-confirmation.cjs'), data],
    {env, timeout: 20000});
});
