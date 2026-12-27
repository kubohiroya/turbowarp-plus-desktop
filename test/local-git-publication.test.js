const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {installEditorGit} = require('../src-main/local-git/editor-ipc');
const {startDesktopGit} = require('../src-main/local-git/service');
const {createDesktopPublication, createPublicationJournal, loadPublicationContract, publicationCapabilities} =
  require('../src-main/local-git/publication');

const contract = loadPublicationContract(process.env.TW_PLUS_DESKTOP_GIT_PUBLICATION_MODULE_DIR, false);
const clientId = 'Iv1_fixture';
const token = 'ghu_publication_fixture';
const remote = 'https://github.com/fixture/work.git';
const id = 'e9c66e25-283c-4bea-9d02-4d4be215005a';
const mergeId = 'ce66442c-d571-45bc-afc7-e73f6f1ead4e';
const head = 'tw-plus/pr-' + id;
const baseOid = 'a'.repeat(40);
const commitOid = 'b'.repeat(40);
const mergeOid = 'c'.repeat(40);
const intent = {id, remote, repositoryId: 7, head, base: 'main', baseOid, commitOid, title: 'Approved title',
  body: 'Approved body', goal: 'merge'};
const target = {id, remote, repositoryId: 7};
const all = publicationCapabilities('pulls-read,pulls-write,checks-read,merge,issues-read,issues-write');
const fakeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async value => Buffer.from(value).map(byte => byte ^ 0xef),
  decryptStringAsync: async bytes => ({result: bytes.map(byte => byte ^ 0xef).toString()})
};

function fakeGitHub () {
  let pullBody;
  const writes = [];
  const state = {branch: null, checks: 'PENDING', merged: false};
  const pull = () => ({
    number: 13, state: state.merged ? 'closed' : 'open', merged: state.merged, merge_commit_sha: state.merged ? mergeOid : null,
    changed_files: 1, body: pullBody, head: {ref: head, sha: commitOid, repo: {id: 7}},
    base: {ref: 'main', sha: baseOid, repo: {id: 7}}
  });
  return {
    writes, state,
    async request (url, {headers, method = 'GET', body}) {
      const target = new URL(url);
      if (target.pathname === '/login/device/code') return Response.json({
        device_code: 'device_fixture', user_code: 'FIXT-1234', verification_uri: 'https://github.com/login/device',
        interval: 1, expires_in: 900
      });
      if (target.pathname === '/login/oauth/access_token') return Response.json({
        access_token: token, refresh_token: 'ghr_fixture', expires_in: 1800, refresh_token_expires_in: 9000
      });
      assert.equal(target.origin, 'https://api.github.com');
      assert.equal(headers.Authorization, 'Bearer ' + token);
      if (target.pathname === '/user') return Response.json({id:1,login:'fixture'});
      if (target.pathname === '/repos/fixture/work') return Response.json({
        id: 7, full_name: 'fixture/work', permissions: {pull: true, push: true}
      });
      if (target.pathname === '/repos/fixture/work/pulls/11') return Response.json({
        number: 11, state: 'open', head: {ref: 'parent', sha: baseOid, repo: {id: 7}},
        base: {ref: 'main', sha: mergeOid, repo: {id: 7}}
      });
      if (target.pathname === '/graphql') {
        assert.equal(method, 'POST');
        assert.deepEqual(JSON.parse(body).variables, {owner: 'fixture', name: 'work', number: 13});
        return Response.json({data: {repository: {databaseId: 7, pullRequest: {
          headRefOid: commitOid, baseRefOid: baseOid, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
          reviewDecision: null, closingIssuesReferences: {totalCount: 0},
          commits: {nodes: [{commit: {oid: commitOid, statusCheckRollup: {
            state: state.checks, contexts: {totalCount: 1}
          }}}]}
        }}}});
      }
      assert.ok(target.pathname.startsWith('/repos/fixture/work/'));
      const route = target.pathname.slice('/repos/fixture/work'.length);
      if (route.startsWith('/git/ref/heads/')) {
        const branch = route.slice('/git/ref/heads/'.length);
        assert.ok(branch === 'main' || branch === head);
        const sha = branch === 'main' ? baseOid : state.branch;
        return sha ? Response.json({ref: 'refs/heads/' + branch, object: {type: 'commit', sha}}) :
          new Response(null, {status: 404});
      }
      if (route === '/pulls' && method === 'GET') return Response.json(pullBody ? [pull()] : []);
      if (route === '/pulls' && method === 'POST') {
        const payload = JSON.parse(body);
        assert.equal(payload.head, head);
        assert.equal(payload.base, 'main');
        assert.equal(payload.title, intent.title);
        assert.ok(payload.body.startsWith(intent.body));
        pullBody = payload.body;
        writes.push('pull');
        return Response.json(pull(), {status: 201});
      }
      if (route === '/pulls/13' && method === 'GET') return Response.json(pull());
      if (route === '/pulls/13/files' && method === 'GET') return Response.json([
        {filename: 'project/project.source.json', sha: 'd'.repeat(40), status: 'modified', additions: 1, deletions: 0}
      ]);
      if (route === '/pulls/13/merge-async' && method === 'PUT') {
        assert.deepEqual(JSON.parse(body), {sha: commitOid, merge_method: 'squash', merge_action: 'default', bypass_rules: false});
        writes.push('merge');
        return Response.json({status: 'pending', details: {uuid: mergeId}}, {status: 202});
      }
      assert.fail('Unexpected GitHub endpoint: ' + route);
    }
  };
}

test('Desktop publication advances a confirmed immutable PR after a scoped branch push and waits for CI', {skip: !contract}, async t => {
  const github = fakeGitHub();
  const service = await startDesktopGit({clientId, request: github.request, wait: async () => {}});
  t.after(() => service.close());
  await service.begin();
  await service.finish();
  await service.createSession(remote, false);
  await assert.rejects(service.authorizePublication(remote, 7), {code: 'FORBIDDEN'});
  await service.createSession(remote, true);
  await assert.rejects(service.authorizePublication(remote, 8), {code: 'FORBIDDEN'});
  await assert.rejects(service.authorizePublication('https://github.com/fixture/other.git', 7), {code: 'FORBIDDEN'});

  const directory = await fs.mkdtemp(path.join(tmpdir(), 'tw-desktop-publication-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const journalOptions = {directory, clientId, safeStorage: fakeStorage, platform: 'darwin'};
  let prompts = 0;
  const open = (capabilities = all) => createDesktopPublication({contract, journal: createPublicationJournal(journalOptions),
    capabilities, authorize: service.authorizePublication, request: github.request, confirmRestore: async () => true,
    async confirm (approved, login) {
      assert.equal(approved.commitOid, commitOid);
      assert.equal(approved.baseOid, baseOid);
      assert.equal(login, 'fixture');
      assert.equal(approved.goal, 'merge');
      return ++prompts > 1 ? 'encrypted' : false;
    }
  });
  await assert.rejects(open(['pulls-read', 'pulls-write']).enqueue(intent), {code: 'FORBIDDEN'});
  const publication = open();
  assert.deepEqual(await publication.repository(remote), {repositoryId: 7, storageChoice: true});
  await assert.rejects(publication.repository('https://github.com/fixture/other.git'), {code: 'FORBIDDEN'});
  const withStacks = open([...all, 'stacks']);
  const parent = {number: 11, head: 'parent', headOid: baseOid, targetBase: 'main'};
  await assert.rejects(publication.stackParent(remote, 11), {code: 'FORBIDDEN'});
  assert.deepEqual(await withStacks.stackParent(remote, 11), parent);
  await assert.rejects(withStacks.enqueue({...intent, base: parent.head, stackParent: {...parent, targetBase: 'other'}}),
    {code: 'PUBLICATION_CHANGED'});
  assert.equal(prompts, 0);
  assert.equal(await publication.enqueue(intent), null);
  assert.equal(await publication.get(target), null);
  assert.equal((await publication.enqueue(intent)).status, 'queued');
  assert.equal((await publication.enqueue(intent)).status, 'queued');
  assert.equal(prompts, 2);
  await assert.rejects(publication.enqueue({...intent, title: 'Changed'}), {code: 'PUBLICATION_CHANGED'});
  const pendingPush = await publication.advance(target);
  assert.equal(pendingPush.awaitingPush, true);
  const session = service.getSession();
  assert.equal(pendingPush.pushAccount, session.account.login);
  assert.equal(pendingPush.pushSessionId, createHash('sha256').update(session.bearer).digest('hex'));
  assert.equal(JSON.stringify(pendingPush).includes(session.bearer), false);
  assert.deepEqual(github.writes, []);

  github.state.branch = commitOid;
  const restarted = open();
  assert.equal((await restarted.advance(target)).status, 'pushed');
  assert.equal((await restarted.advance(target)).status, 'issueReady');
  assert.equal((await restarted.advance(target)).status, 'waiting');
  assert.equal((await restarted.advance(target)).status, 'waiting');
  assert.deepEqual(github.writes, ['pull']);
  github.state.checks = 'SUCCESS';
  assert.equal((await restarted.advance(target)).status, 'ready');
  assert.equal((await restarted.advance(target)).mergeRequestId, mergeId);
  github.state.merged = true;
  assert.equal((await restarted.advance(target)).status, 'merged');
  const final = await restarted.advance(target);
  assert.equal(final.status, 'done');
  assert.equal(final.mergeOid, mergeOid);
  assert.deepEqual(github.writes, ['pull', 'merge']);
  assert.equal(JSON.stringify(final).includes(token), false);
  await service.disconnect();
  await assert.rejects(restarted.advance(target), {code: 'FORBIDDEN'});
});

test('publication capability setup and IPC allow only the configured Plus Editor top frame', async () => {
  assert.deepEqual(publicationCapabilities('pulls-read,pulls-write'), ['pulls-read', 'pulls-write']);
  assert.equal(publicationCapabilities('pulls-write'), null);
  assert.equal(publicationCapabilities('pulls-read,pulls-write,pulls-write'), null);
  assert.equal(publicationCapabilities('pulls-read,pulls-write,unknown'), null);
  assert.equal(loadPublicationContract('./relative', false), null);
  const ipc = new EventEmitter();
  const handles = new Map();
  ipc.handle = (name, handle) => handles.set(name, handle);
  const contents = new EventEmitter();
  const frame = {url: 'tw-editor://./plus-gui/gui.html'};
  contents.mainFrame = frame;
  installEditorGit(ipc, contents, {clientId, publication: {capabilities: all}});
  const event = {sender: contents, senderFrame: frame};
  ipc.emit('local-git-publication-enabled', event);
  assert.equal(event.returnValue, true);
  assert.deepEqual(await handles.get('local-git-publication-capabilities')(event), all);
  const child = {sender: contents, senderFrame: {url: frame.url}};
  ipc.emit('local-git-publication-enabled', child);
  assert.equal(child.returnValue, false);
  await assert.rejects(handles.get('local-git-publication-advance')(child, target), {message: 'GIT_UNAVAILABLE'});
  await assert.rejects(handles.get('local-git-publication-stack-parent')(child, remote, 11), {message: 'GIT_UNAVAILABLE'});
});

test('the Editor preload binds publication to the selected GitHub App slot and never falls back', async t => {
  const github = fakeGitHub();
  t.mock.method(globalThis, 'fetch', github.request);
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'tw-desktop-slot-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const ipc = new EventEmitter();
  const handles = new Map();
  ipc.handle = (name, handler) => handles.set(name, handler);
  const contents = new EventEmitter();
  const frame = contents.mainFrame = {url: 'tw-editor://./plus-gui/gui.html'};
  const event = {sender: contents, senderFrame: frame};
  let storageCalls = 0;
  const unavailable = {isAsyncEncryptionAvailable: async () => { storageCalls++; return false; }};
  let prompts = 0;
  installEditorGit(ipc, contents, {clientId, confirmPairRepository: async () => true, publication: {
    contract, capabilities: [...all, 'stacks'], request: github.request,
    journal: createPublicationJournal({directory, clientId, safeStorage: unavailable, platform: 'darwin'}),
    async confirm (approved, login) {
      assert.equal(login, 'fixture');
      assert.equal(approved.commitOid, commitOid);
      return ++prompts > 1;
    }
  }});
  const ipcRenderer = {
    sendSync (name) {
      const request = {...event};
      ipc.emit(name, request);
      return request.returnValue;
    },
    invoke: (name, ...args) => handles.get(name)(event, ...args),
    on () {}
  };
  const exposed = {};
  const code = await fs.readFile(require.resolve('../src-preload/editor.js'), 'utf8');
  require('node:vm').runInNewContext(code, {
    require: name => {
      assert.equal(name, 'electron');
      return {contextBridge: {exposeInMainWorld: (key, value) => { exposed[key] = value; }}, ipcRenderer, webFrame: {}};
    },
    window: {addEventListener () {}}, document: {addEventListener () {}}, navigator: {userAgent: ''}, console, Error, URL, process: {}
  });
  const {localGitAccounts: accounts, localGitPublication: publication} = exposed.EditorPreload;
  const slot = await accounts.create();
  t.after(() => accounts.disconnect(slot));
  await accounts.begin(slot);
  await accounts.finish(slot);
  const select = async write => {
    const session = await accounts.authorizeRepository(slot, remote, write);
    return createHash('sha256').update(session.bearer).digest('hex');
  };
  const key = await select(true);
  const denied = {message: 'FORBIDDEN'};
  await assert.rejects(publication.repository(remote), denied);
  const bound = publication.forSession(key);
  await assert.rejects(publication.forSession('a'.repeat(64)).enqueue(intent), denied);
  assert.equal(prompts, 0);
  await assert.rejects(bound.repository('https://github.com/fixture/other.git'), denied);
  await assert.rejects(bound.get({...target, repositoryId: 8}), denied);
  assert.deepEqual(await bound.repository(remote), {repositoryId: 7, storageChoice: true});
  assert.equal((await bound.stackParent(remote, 11)).number, 11);
  assert.equal(await bound.enqueue(intent), null);
  assert.equal(await bound.get(target), null);
  assert.equal((await bound.enqueue(intent)).status, 'queued');
  assert.equal((await bound.advance(target)).pushSessionId, key);
  const readOnly = publication.forSession(await select(false));
  await assert.rejects(readOnly.repository(remote), denied);
  await assert.rejects(bound.advance(target), denied);
  const refreshed = publication.forSession(await select(true));
  assert.equal((await refreshed.get(target)).status, 'queued');
  assert.equal((await refreshed.get(target)).storage, 'memory');
  assert.equal(storageCalls, 0);
  assert.deepEqual(await fs.readdir(directory), []);
  await accounts.disconnect(slot);
  await assert.rejects(refreshed.get(target), denied);
  assert.deepEqual(github.writes, []);
});

test('memory approvals are isolated by account, copied and forgotten on restart', {skip: !contract}, async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'tw-memory-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const open = () => createPublicationJournal({clientId, directory, platform: 'darwin',
    safeStorage: new Proxy({}, {get () { assert.fail('Unexpected safeStorage access'); }})});
  const connect = (journal, login = 'fixture') => createDesktopPublication({
    journal, contract, capabilities: all, confirm: async () => true,
    authorize: async () => ({repositoryId: 7, account: {login}, signal: new AbortController().signal})
  });
  const journal = open();
  // Renderer input must not override the native choice.
  const queued = await connect(journal).enqueue({...intent, storage: 'encrypted'});
  assert.equal(queued.storage, 'memory');
  queued.intent.title = 'Mutated';
  assert.equal((await connect(journal).get(target)).intent.title, 'Approved title');
  await assert.rejects(connect(journal, 'other').get(target), {code: 'FORBIDDEN'});
  assert.equal(await connect(open()).get(target), null);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('encrypted jobs require native opt-in and explicit restoration before decryption', {skip: !contract}, async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'tw-restore-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  let approvals = 0;
  let restores = 0;
  let accesses = 0;
  let allow = false;
  let login = 'fixture';
  const open = safeStorage => createDesktopPublication({
    contract, capabilities: all, journal: createPublicationJournal({clientId, directory, platform: 'darwin', safeStorage}),
    confirm: async () => { approvals++; return 'encrypted'; },
    confirmRestore: async () => { restores++; return allow; },
    authorize: async () => ({repositoryId: 7, account: {login}, signal: new AbortController().signal})
  });
  const unavailable = {isAsyncEncryptionAvailable: async () => false};
  const failed = open(unavailable);
  await assert.rejects(failed.enqueue(intent), {code: 'STORAGE_FAILURE'});
  assert.equal(await failed.get(target), null);
  assert.equal((await open(fakeStorage).enqueue(intent)).storage, 'encrypted');
  const restarted = open({...fakeStorage, isAsyncEncryptionAvailable: async () => { accesses++; return true; }});
  await assert.rejects(restarted.get(target), {code: 'RESTORE_DECLINED'});
  await assert.rejects(restarted.enqueue(intent), {code: 'RESTORE_DECLINED'});
  assert.equal(accesses, 0);
  assert.equal(approvals, 2);
  allow = true;
  assert.equal((await restarted.get(target)).storage, 'encrypted');
  assert.equal((await restarted.enqueue(intent)).intent.id, id);
  assert.equal(restores, 3);
  assert.equal(approvals, 2);
  const before = accesses;
  login = 'other';
  await assert.rejects(restarted.get(target), {code: 'FORBIDDEN'});
  assert.equal(accesses, before);
  login = 'fixture';
  await assert.rejects(open(unavailable).enqueue(intent), {code: 'STORAGE_FAILURE'});
  assert.equal(approvals, 2);
});

const {confirmPublication} = require('../src-main/local-git/publication-confirmation');

async function approvalWindow (t) {
  const parent = new EventEmitter();
  parent.isDestroyed = () => false;
  const controller = new AbortController();
  let modal;
  class Window extends EventEmitter {
    constructor (options) {
      super();
      modal = this;
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        ipc: new EventEmitter(), mainFrame: {},
        setWindowOpenHandler: handler => { this.open = handler; },
        getURL: () => this.webContents.mainFrame.url,
        send: (channel, data) => { this.sent = {channel, data}; }
      });
    }
    async loadFile (file) { this.webContents.mainFrame.url = require('node:url').pathToFileURL(file).href; }
    show () { this.visible = true; }
    isDestroyed () { return !!this.destroyed; }
    destroy () { this.destroyed = true; this.emit('closed'); }
  }
  const result = confirmPublication(parent, intent, 'fixture', controller.signal, true, Window);
  t.after(() => controller.abort());
  await new Promise(resolve => setImmediate(resolve));
  const sender = modal.webContents;
  const answer = (choice, other = {}) => sender.ipc.emit('publication-choice',
    {sender, senderFrame: sender.mainFrame, ...other}, choice);
  assert.ok(modal.visible);
  assert.equal(modal.options.parent, parent);
  assert.equal(modal.options.modal, true);
  assert.equal(modal.options.webPreferences.sandbox, true);
  assert.equal(modal.options.webPreferences.contextIsolation, true);
  assert.equal(modal.options.webPreferences.nodeIntegration, false);
  assert.deepEqual(modal.open(), {action: 'deny'});
  assert.deepEqual(modal.sent, {channel: 'publication-summary', data: {intent, login: 'fixture', ja: true}});
  return {modal, parent, controller, answer, result};
}

test('only the isolated approval frame can authorize the original publication once', async t => {
  const {modal, parent, answer, result} = await approvalWindow(t);
  answer('encrypted', {sender: parent});
  answer('encrypted', {senderFrame: {...modal.webContents.mainFrame}});
  answer(true);
  answer('approve');
  assert.equal(modal.isDestroyed(), false);
  answer('memory');
  answer('encrypted');
  assert.equal(await result, true);
  assert.equal(modal.isDestroyed(), true);
  assert.equal(parent.listenerCount('closed'), 0);
  const next = await approvalWindow(t);
  next.answer('encrypted');
  assert.equal(await next.result, 'encrypted');
});

test('cancel, close, abort, navigation and a lost approval window never authorize publication', async t => {
  for (const stop of [prompt => prompt.answer('cancel'), prompt => prompt.modal.destroy(),
    prompt => prompt.controller.abort(), prompt => prompt.parent.emit('closed'),
    prompt => prompt.modal.webContents.emit('did-start-navigation'),
    prompt => prompt.modal.webContents.emit('render-process-gone')]) {
    const prompt = await approvalWindow(t);
    stop(prompt);
    prompt.answer('memory');
    assert.equal(await prompt.result, false);
    assert.equal(prompt.modal.isDestroyed(), true);
  }
});
