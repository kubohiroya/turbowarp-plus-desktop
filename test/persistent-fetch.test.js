const {test} = require('node:test');
const assert = require('node:assert/strict');

const url = 'https://example.invalid/file.js';
const run = async (t, answers, opts, onWait) => {
  const {persistentFetch} = await import('../scripts/lib.mjs');
  t.mock.method(console, 'warn', () => {});
  const waits = [];
  let calls = 0;
  const result = await persistentFetch(url, opts, {
    fetch: async () => {
      const answer = answers[Math.min(calls++, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return new Response('body', {status: answer});
    },
    wait: async ms => { waits.push(ms); onWait?.(); }
  }).then(response => response.text(), error => error);
  return {result, calls, waits};
};

test('a build download is tried again, after a longer wait each time, while the server or network fails', async t => {
  const {result, calls, waits} = await run(t, [503, 429, new TypeError('fetch failed'), 200]);
  assert.equal(result, 'body');
  assert.equal(calls, 4);
  assert.deepEqual(waits, [2000, 5000, 15000]);
});

test('a build download that keeps failing reports the status and address', async t => {
  const {result, calls} = await run(t, [503]);
  assert.equal(result.message, `HTTP 503 fetching ${url}`);
  assert.equal(calls, 5);
});

test('a build download that the server refuses is not tried again', async t => {
  const {result, calls, waits} = await run(t, [404]);
  assert.equal(result.message, `HTTP 404 fetching ${url}`);
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});

test('a build download stops trying once its time is up, and reports the failure it met', async t => {
  const limit = new AbortController();
  const {result, calls} = await run(t, [503], {signal: limit.signal}, () => limit.abort());
  assert.equal(result.message, `HTTP 503 fetching ${url}`);
  assert.equal(calls, 1);
});

test('importing retry-fetch makes the downloads of other build tools try again', async t => {
  const {createServer} = require('node:http');
  const {execFile} = require('node:child_process');
  const {pathToFileURL} = require('node:url');
  const path = require('node:path');
  let requests = 0;
  const server = createServer((_request, response) => {
    response.statusCode = requests++ ? 200 : 503;
    response.end('styles');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const output = await new Promise((resolve, reject) => execFile(process.execPath, [
    '--import', pathToFileURL(path.join(__dirname, '../scripts/retry-fetch.mjs')).href,
    '-e', `fetch('http://127.0.0.1:${server.address().port}/').then(r => r.text()).then(text => process.stdout.write(text))`
  ], (error, stdout) => error ? reject(error) : resolve(stdout)));
  assert.equal(output, 'styles');
  assert.equal(requests, 2);
});
