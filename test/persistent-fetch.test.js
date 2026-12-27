const {test} = require('node:test');
const assert = require('node:assert/strict');

const url = 'https://example.invalid/file.js';
const run = async (t, answers) => {
  const {persistentFetch} = await import('../scripts/lib.mjs');
  t.mock.method(console, 'warn', () => {});
  const waits = [];
  let calls = 0;
  const result = await persistentFetch(url, undefined, {
    fetch: async () => {
      const answer = answers[Math.min(calls++, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return new Response('body', {status: answer});
    },
    wait: async ms => { waits.push(ms); }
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
