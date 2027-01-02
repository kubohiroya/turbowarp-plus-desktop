const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EDITOR_ORIGIN} = require('../src-main/local-git/git-proxy');
const {startDesktopGit} = require('../src-main/local-git/service');

// The `issue-log` routes of the loopback proxy, against a stand-in for api.github.com that keeps Issues and comments.

const remote = 'https://github.com/owner/project.git';
const chat = '<!-- tw-plus-chat:1 {} -->';
const me = {id: 1, login: 'sakura'};
const writeId = (index = 1) => '00000000-0000-4000-8000-' + String(index).padStart(12, '0');
const wait = Symbol('wait');

function gitHub () {
  const github = {
    time: 100_000, private: false, push: true, archived: false, calls: [], comments: [], nextId: 5_000_000_000,
    // Answers that replace GitHub's, each used once. `after` lets the write happen first.
    faults: [],
    issues: [{number: 1, title: 'Jump', body: 'Too high'}, {number: 2, title: 'A pull request', body: '', pull_request: {}}],
    now: () => github.time,
    wait: async milliseconds => { github.time += milliseconds; }
  };
  const show = comment => ({
    id: comment.id, node_id: 'IC_secret', body: comment.body, user: comment.user && {...comment.user, node_id: 'U_secret'},
    author_association: comment.user?.id === me.id ? 'OWNER' : 'NONE', created_at: '2027-01-02T03:00:00Z',
    updated_at: comment.at
  });
  function answer (url, options) {
    const method = options.method ?? 'GET';
    const path = url.pathname.replace('/repos/owner/project', '');
    const body = options.body ? JSON.parse(options.body) : {};
    if (path === '') {
      return Response.json({id: 42, full_name: 'owner/project', private: github.private, archived: github.archived,
        permissions: {pull: true, push: github.push, admin: false}});
    }
    if (path === '/issues') {
      if (method === 'GET') return Response.json(github.issues.toReversed());
      const issue = {number: github.issues.length + 1, ...body};
      github.issues.push(issue);
      return Response.json(issue, {status: 201});
    }
    const [, number, list] = /^\/issues\/([0-9]+)(\/comments)?$/u.exec(path) ?? [];
    if (number && !list) {
      const issue = github.issues.find(item => item.number === Number(number));
      return issue ? Response.json({...issue, user: me, author_association: 'OWNER'}) : new Response(null, {status: 404});
    }
    if (list) {
      if (method === 'POST') {
        const comment = {id: github.nextId++, issue: Number(number), user: me, body: body.body, at: '2027-01-02T04:00:00Z'};
        github.comments.push(comment);
        return Response.json(show(comment), {status: 201});
      }
      const since = url.searchParams.get('since') ?? '', page = Number(url.searchParams.get('page'));
      const found = github.comments.filter(item => item.issue === Number(number) && item.at >= since)
        .slice((page - 1) * 30, page * 30).map(show);
      const etag = 'W/"' + found.length + '-' + since + '"';
      return new Headers(options.headers).get('if-none-match') === etag
        ? new Response(null, {status: 304}) : Response.json(found, {headers: {ETag: etag}});
    }
    const comment = github.comments.find(item => '/issues/comments/' + item.id === path);
    if (!comment) return new Response(null, {status: 404});
    if (method === 'PATCH') Object.assign(comment, body, {at: '2027-01-02T05:00:00Z'});
    return Response.json(show(comment));
  }
  github.request = async (input, options) => {
    options.signal?.throwIfAborted();
    const url = new URL(input), method = options.method ?? 'GET';
    if (url.pathname === '/login/device/code') {
      return Response.json({device_code: 'device_token', user_code: 'ABCD-EFGH',
        verification_uri: 'https://github.com/login/device', expires_in: 60, interval: 1});
    }
    if (url.pathname === '/login/oauth/access_token') {
      return Response.json({access_token: 'ghu_one', refresh_token: 'ghr_one', expires_in: 3600,
        refresh_token_expires_in: 7200});
    }
    if (url.pathname === '/user') return Response.json(me);
    assert.equal(url.origin, 'https://api.github.com');
    github.calls.push({method, url: input, body: options.body, headers: new Headers(options.headers)});
    const index = github.faults.findIndex(fault => fault.method === method && url.pathname.includes('/issues'));
    const fault = index < 0 ? null : github.faults.splice(index, 1)[0];
    if (fault && !fault.after) return fault.reply();
    const response = answer(url, options);
    if (fault?.reply === wait) return fault.gate.then(() => response);
    return fault ? fault.reply() : response;
  };
  return github;
}

async function start (t, {issues = true, write = false, githubApi = 'issue-log', token, ...options} = {}) {
  const github = gitHub();
  const {request, now} = github;
  const service = await startDesktopGit({
    clientId: token ? undefined : 'Iv1_test', request, now, wait: github.wait, githubApi,
    ...(token && {promptPersonalToken: async () => token}), ...options
  });
  t.after(() => service.close());
  if (token) await service.connectPersonalAccessToken(remote);
  else {
    await service.begin();
    await service.finish();
  }
  const session = await service.createSession(remote, write, false, issues);
  const call = (method, path, value, headers = {}) => fetch(service.connection.proxyOrigin + '/v1/github/owner/project' + path, {
    method, ...(value !== undefined && {body: JSON.stringify(value)}),
    headers: {
      Origin: EDITOR_ORIGIN, Authorization: 'Bearer ' + session.bearer,
      ...(value !== undefined && {'Content-Type': 'application/json'}), ...headers
    }
  });
  const comment = (body, id = writeId(), issue = 1) =>
    call('POST', '/issues/' + issue + '/comments', {body}, {'Issue-Write-Id': id});
  const sent = method => github.calls.filter(item => item.method === method);
  return {github, service, call, comment, sent};
}

async function ok (pending) {
  const response = await pending;
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(text, /ghu_|secret/u);
  return JSON.parse(text);
}

async function refused (pending, status, code) {
  const response = await pending;
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  assert.equal(value.code, code);
}

test('tells what the repository is at the moment', async t => {
  const {github, call} = await start(t);
  assert.deepEqual(await ok(call('GET', '/repository')), {id: 42, name: 'owner/project', private: false, canWrite: true});
  github.private = github.archived = true;
  assert.deepEqual(await ok(call('GET', '/repository')), {id: 42, name: 'owner/project', private: true, canWrite: false});
  // Who can read a conversation is never guessed.
  github.private = undefined;
  await refused(call('GET', '/repository'), 502, 'UPSTREAM_FAILURE');
});

test('reads Issues, and leaves pull requests out', async t => {
  const {github, call} = await start(t, {issues: false});
  assert.deepEqual(await ok(call('GET', '/issues?page=2')), {issues: [{number: 1, title: 'Jump'}], more: false});
  assert.equal(github.calls.at(-1).url,
    'https://api.github.com/repos/owner/project/issues?state=open&sort=created&direction=desc&per_page=50&page=2');
  assert.deepEqual(await ok(call('GET', '/issues/1')), {number: 1, title: 'Jump', body: 'Too high', association: 'OWNER'});
  for (const number of [2, 9]) await refused(call('GET', '/issues/' + number), 404, 'ISSUE_NOT_FOUND');
  github.issues = Array.from({length: 50}, (_, index) => ({number: index + 1, title: 'PR', body: '', pull_request: {}}));
  assert.deepEqual(await ok(call('GET', '/issues')), {issues: [], more: true});
});

test('reads comments by page, by time and by ETag', async t => {
  const {github, call} = await start(t);
  for (let index = 0; index < 31; index++) {
    github.comments.push({id: index + 1, issue: 1, body: index === 1 ? null : 'text ' + index,
      user: index === 1 ? null : index ? {id: 9, login: 'sora'} : me,
      at: '2027-01-02T03:00:' + String(index).padStart(2, '0') + 'Z'});
  }
  const first = await ok(call('GET', '/issues/1/comments'));
  assert.equal(first.more, true);
  assert.equal(first.comments.length, 30);
  assert.deepEqual(first.comments[0], {id: 1, body: 'text 0', login: 'sakura', association: 'OWNER', mine: true,
    createdAt: '2027-01-02T03:00:00Z', updatedAt: '2027-01-02T03:00:00Z'});
  assert.deepEqual(first.comments.slice(1, 3).map(item => [item.login, item.body, item.mine]),
    [['ghost', '', false], ['sora', 'text 2', false]]);
  const since = '/issues/1/comments?page=1&since=2027-01-02T03%3A00%3A30Z';
  const late = await ok(call('GET', since));
  assert.deepEqual(late.comments.map(item => item.id), [31]);
  const unchanged = await call('GET', since, undefined, {'If-None-Match': late.etag});
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), '');
  assert.equal(unchanged.headers.get('access-control-allow-origin'), EDITOR_ORIGIN);
});

test('creates an Issue and a comment once for one ID', async t => {
  const {github, call, comment, sent} = await start(t);
  const draft = {title: '猫の部屋', body: '招待'};
  const create = value => call('POST', '/issues', value, {'Issue-Write-Id': writeId()});
  assert.deepEqual(await ok(create(draft)), {number: 3});
  assert.deepEqual(await ok(create(draft)), {number: 3});
  assert.deepEqual(JSON.parse(sent('POST')[0].body), draft);
  await refused(create({...draft, title: '別の部屋'}), 409, 'ISSUE_WRITE_CONFLICT');
  const made = await ok(comment(chat, writeId(2)));
  assert.deepEqual(made, {id: 5_000_000_000, updatedAt: '2027-01-02T04:00:00Z'});
  assert.deepEqual(await ok(comment(chat, writeId(2))), made);
  assert.equal(github.comments.length, 1);
  assert.equal(sent('POST').length, 2);
});

test('sends a comment again only after the first request can no longer arrive', async t => {
  const {github, comment} = await start(t);
  github.faults.push({method: 'POST', reply: () => { throw new TypeError('connection lost'); }});
  await refused(comment(chat), 502, 'UPSTREAM_FAILURE');
  await refused(comment(chat), 409, 'ISSUE_WRITE_PENDING');
  github.time += 61_000;
  await ok(comment(chat));
  await ok(comment(chat));
  assert.equal(github.comments.length, 1);
  // A server error may come after the comment was made.
  github.faults.push({method: 'POST', after: true, reply: () => new Response(null, {status: 502})});
  await refused(comment('x', writeId(2)), 502, 'UPSTREAM_FAILURE');
  await refused(comment('x', writeId(2)), 409, 'ISSUE_WRITE_PENDING');
  assert.equal(github.comments.length, 2);
});

test('keeps what was created after the Editor went away', async t => {
  const {github, service, comment} = await start(t);
  const session = service.getSession();
  let open;
  const gate = new Promise(resolve => { open = resolve; });
  github.faults.push({method: 'POST', after: true, reply: wait, gate});
  const gone = new AbortController();
  const lost = fetch(service.connection.proxyOrigin + '/v1/github/owner/project/issues/1/comments', {
    method: 'POST', body: JSON.stringify({body: chat}), signal: gone.signal,
    headers: {Origin: EDITOR_ORIGIN, Authorization: 'Bearer ' + session.bearer, 'Content-Type': 'application/json',
      'Issue-Write-Id': writeId()}
  });
  while (github.comments.length === 0) await new Promise(resolve => setImmediate(resolve));
  gone.abort();
  await assert.rejects(lost, {name: 'AbortError'});
  open();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await ok(comment(chat))).id, 5_000_000_000);
  assert.equal(github.comments.length, 1);
});

test('lets an ID be used again after GitHub refused the write', async t => {
  const {github, comment} = await start(t);
  const json = (message, status, headers) => () => Response.json({message}, {status, headers});
  for (const [reply, status, code] of [
    [json('slow down', 403, {'Retry-After': '30'}), 429, 'RATE_LIMITED'],
    [json('Resource not accessible by integration', 403), 403, 'ISSUES_PERMISSION_REQUIRED'],
    [json('Unable to create comment because issue is locked.', 403), 403, 'FORBIDDEN'],
    [json('Validation Failed', 422), 422, 'ISSUE_WRITE_REJECTED'],
    [() => new Response(null, {status: 404}), 404, 'ISSUE_NOT_FOUND'],
    [() => new Response(null, {status: 301}), 409, 'REDIRECT_REJECTED']
  ]) {
    github.faults.push({method: 'POST', reply});
    await refused(comment(chat), status, code);
  }
  // The comment is not sent when the number belongs to a pull request.
  await refused(comment(chat, writeId(), 2), 404, 'ISSUE_NOT_FOUND');
  await ok(comment(chat));
  assert.equal(github.comments.length, 1);
});

test('tells when Issues are off in the repository', async t => {
  const {github, call} = await start(t);
  github.faults.push({method: 'GET', reply: () => new Response(null, {status: 410})});
  await refused(call('GET', '/issues'), 409, 'ISSUES_DISABLED');
});

test('edits only chat comments of the same account', async t => {
  const {github, call, sent} = await start(t);
  const at = '2027-01-02T03:00:00Z';
  github.comments.push({id: 1, issue: 1, user: me, body: 'a ' + chat, at}, {id: 2, issue: 1, user: me, body: 'My own words', at},
    {id: 3, issue: 1, user: {id: 9, login: 'sakura'}, body: chat, at});
  const edit = (id, body) => call('PATCH', '/issues/comments/' + id, {body});
  assert.deepEqual(await ok(edit(1, 'b ' + chat)), {updatedAt: '2027-01-02T05:00:00Z'});
  assert.equal(github.comments[0].body, 'b ' + chat);
  await refused(edit(2, chat), 403, 'FORBIDDEN');
  await refused(edit(3, chat), 403, 'FORBIDDEN');
  await refused(edit(4, chat), 404, 'ISSUE_COMMENT_NOT_FOUND');
  await refused(edit(1, 'without the mark'), 400, 'BAD_REQUEST');
  assert.equal(sent('PATCH').length, 1);
});

test('writes only with the grant and the right to push', async t => {
  // `write` allows a push. It does not allow writing Issues.
  const other = await start(t, {issues: false, write: true});
  await refused(other.comment(chat), 403, 'FORBIDDEN');
  await refused(other.call('PATCH', '/issues/comments/1', {body: chat}), 403, 'FORBIDDEN');
  assert.equal(other.sent('POST').length, 0);
  await assert.rejects(other.service.createSession(remote, false, false, 'yes'), {code: 'BAD_REQUEST'});
  const {github, comment, sent} = await start(t);
  github.push = false;
  await refused(comment(chat), 403, 'FORBIDDEN');
  assert.equal(sent('POST').length, 0);
});

test('asks before it gives the grant, and works with a personal access token', async t => {
  const asked = [];
  const {comment, github} = await start(t, {token: 'github_pat_fixture', confirmRepository: async request => {
    asked.push(request);
    return true;
  }});
  assert.deepEqual(asked.map(({write, review, issues}) => ({write, review, issues})),
    [{write: false, review: false, issues: true}]);
  await ok(comment(chat));
  assert.equal(github.calls.at(-1).headers.get('authorization'), 'Bearer github_pat_fixture');
  github.faults.push({method: 'POST', reply: () => Response.json(
    {message: 'Resource not accessible by personal access token'}, {status: 403})});
  await refused(comment(chat, writeId(2)), 403, 'ISSUES_PERMISSION_REQUIRED');
});

test('stops at 256 creations in one session', async t => {
  const {comment, github, sent} = await start(t);
  for (let index = 1; index <= 256; index++) await ok(comment(chat, writeId(index)));
  await refused(comment(chat, writeId(257)), 429, 'RATE_LIMITED');
  await ok(comment(chat));
  assert.equal(github.comments.length, 256);
  assert.equal(sent('POST').length, 256);
});

test('refuses other paths, queries, headers and bodies before asking GitHub', async t => {
  const {github, call} = await start(t);
  const calls = github.calls.length, id = {'Issue-Write-Id': writeId()}, body = {body: chat};
  for (const [method, path, value, headers] of [
    ['GET', '/issues?page=0'], ['GET', '/issues?page=51'], ['GET', '/issues?page=1&page=2'], ['GET', '/issues?state=all'],
    ['GET', '/issues/01'], ['GET', '/issues/2147483648'], ['GET', '/issues/1?page=1'], ['GET', '/issues/1/timeline'],
    ['GET', '/issues/1/comments?page=1001'], ['GET', '/issues/1/comments?since=yesterday'],
    ['GET', '/issues/1/comments?since=2027-13-45T03:04:05Z'], ['GET', '/issues/comments/1'], ['GET', '/repository?page=1'],
    ['POST', '/repository', body, id], ['DELETE', '/issues/comments/1'], ['PATCH', '/issues/1', body],
    ['PATCH', '/issues/comments/99999999999999999', body], ['PATCH', '/issues/comments/1', body, id],
    ['PATCH', '/issues/comments/1', {...body, state: 'closed'}], ['GET', '/issues', undefined, id],
    ['GET', '/issues/1/comments', undefined, {'If-None-Match': '*'}], ['POST', '/issues/1/comments', body],
    ['POST', '/issues/1/comments', body, {'Issue-Write-Id': '1'}], ['POST', '/issues/1/comments', {body: ' '}, id],
    ['POST', '/issues/1/comments', {body: 'x'.repeat(65_537)}, id], ['POST', '/issues/1/comments', {body: 1}, id],
    ['POST', '/issues', body, id], ['POST', '/issues', {...body, title: ' '}, id],
    ['POST', '/issues', {...body, title: 'x'.repeat(257)}, id], ['POST', '/issues', {...body, title: 'x', labels: []}, id]
  ]) {
    const response = await call(method, path, value, headers);
    assert.equal(response.status, 400, method + ' ' + path);
  }
  assert.equal(github.calls.length, calls);
});

test('answers preflights, and nothing when it is not enabled', async t => {
  const {call} = await start(t);
  const preflight = (method, path, names) => call('OPTIONS', path, undefined,
    {'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': names});
  for (const [method, path, names] of [['GET', '/issues/1/comments', 'authorization, if-none-match'],
    ['POST', '/issues', 'authorization, content-type, issue-write-id'],
    ['PATCH', '/issues/comments/1', 'authorization, content-type'], ['GET', '/repository', 'authorization']]) {
    const response = await preflight(method, path, names);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-methods'), method);
    assert.equal(response.headers.get('access-control-allow-headers'), names);
  }
  await refused(preflight('GET', '/issues', 'authorization, if-none-match'), 403, 'FORBIDDEN');
  await refused(preflight('POST', '/issues', 'review-submit-id'), 403, 'FORBIDDEN');
  const off = await start(t, {githubApi: 'repository-rename'});
  for (const path of ['/issues', '/repository', '/issues/1/comments']) {
    await refused(off.call('GET', path), 404, 'GITHUB_API_UNAVAILABLE');
  }
});
