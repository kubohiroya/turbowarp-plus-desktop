const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');
const {createExternalEditorStore, installExternalEditor} = require('../src-main/external-editor');

const fakeSessions = () => {
  const open = new Map();
  const calls = [];
  return {
    calls,
    async open (input) {
      calls.push(['open', input]);
      if (input.sourceName === 'fail.yml') throw Object.assign(new Error('VSCode could not be started.'), {status: 503});
      if (input.sourceName === 'crash.yml') throw new Error('/private/path detail');
      const id = `id-${open.size + 1}`;
      open.set(id, input.source);
      return {id, revision: 1, opened: true};
    },
    async reopen (id) { calls.push(['reopen', id]); return {id, opened: true}; },
    async read (id) { return {id, source: open.get(id), revision: 1}; },
    async close (id) { calls.push(['close', id]); return {id, closed: true}; }
  };
};

const fixture = (sessions, {enabled = true, getSessions = async () => sessions} = {}) => {
  const listeners = new Map();
  const handlers = new Map();
  const webContents = new EventEmitter();
  const state = {trusted: true};
  installExternalEditor({
    on: (channel, listener) => listeners.set(channel, listener),
    handle: (channel, handler) => handlers.set(channel, handler)
  }, webContents, {enabled, trusted: () => state.trusted, getSessions});
  return {
    webContents, state, handlers,
    invoke: (channel, argument) => handlers.get(channel)({}, argument),
    sendSync: channel => {
      const event = {};
      listeners.get(channel)?.(event);
      return event.returnValue;
    }
  };
};

test('a window opens, reads and closes only the working copies it opened', async () => {
  const sessions = fakeSessions();
  const first = fixture(sessions);
  const second = fixture(sessions);
  const input = {source: 'a: 1', sourceName: 'story.yml'};
  const {value: {id}} = await first.invoke('external-editor-open', input);
  assert.equal((await first.invoke('external-editor-read', id)).value.source, 'a: 1');
  assert.equal((await first.invoke('external-editor-reopen', id)).value.opened, true);
  for (const channel of ['external-editor-read', 'external-editor-reopen', 'external-editor-close']) {
    assert.deepEqual(await second.invoke(channel, id), {error: 'The YAML session is no longer active.'});
  }
  assert.equal((await first.invoke('external-editor-close', id)).value.closed, true);
  assert.deepEqual(await first.invoke('external-editor-read', id), {error: 'The YAML session is no longer active.'});
});

test('other frames are refused and unexpected failures do not expose their details', async t => {
  t.mock.method(console, 'error', () => {});
  const sessions = fakeSessions();
  const window = fixture(sessions);
  assert.deepEqual(await window.invoke('external-editor-open', {source: '', sourceName: 'fail.yml'}),
    {error: 'VSCode could not be started.'});
  assert.deepEqual(await window.invoke('external-editor-open', {source: '', sourceName: 'crash.yml'}),
    {error: 'The external editor could not be used.'});
  sessions.calls.length = 0;
  window.state.trusted = false;
  assert.equal(window.sendSync('external-editor-enabled'), false);
  assert.deepEqual(await window.invoke('external-editor-open', {source: ''}), {error: 'FORBIDDEN'});
  assert.deepEqual(sessions.calls, []);
});

test('leaving the project closes its sessions, including one that was still opening', async () => {
  const sessions = fakeSessions();
  const window = fixture(sessions);
  const {value: {id}} = await window.invoke('external-editor-open', {source: 'a: 1'});
  const opening = window.invoke('external-editor-open', {source: 'b: 1'});
  window.webContents.emit('did-navigate');
  assert.deepEqual(await opening, {error: 'The project was closed.'});
  assert.deepEqual(sessions.calls.filter(([name]) => name === 'close').map(call => call[1]).sort(), [id, 'id-2']);
});

test('the shared store starts once and can start again after a failure', async () => {
  let starts = 0;
  const store = createExternalEditorStore(async () => {
    if (++starts === 1) throw new Error('no space');
    return {starts};
  });
  await assert.rejects(store());
  assert.equal(await store(), await store());
  assert.equal(starts, 2);
});

test('the preload offers the port only when the main process enables it', async () => {
  const code = readFileSync(path.join(__dirname, '../src-preload/editor.js'), 'utf8');
  const load = window => {
    const exposed = {};
    const ipcRenderer = {
      sendSync: channel => window.sendSync(channel),
      invoke: (channel, ...args) => window.invoke(channel, ...args),
      on () {}
    };
    runInNewContext(code, {
      require: name => {
        assert.equal(name, 'electron');
        return {contextBridge: {exposeInMainWorld: (key, value) => { exposed[key] = value; }}, ipcRenderer,
          webFrame: {}, webUtils: {}};
      },
      window: {addEventListener () {}}, document: {addEventListener () {}}, navigator: {userAgent: ''}, console, Error, URL, process: {}
    });
    return exposed.EditorPreload.externalEditor;
  };
  assert.equal(load(fixture(fakeSessions(), {enabled: false})), null);
  const port = load(fixture(fakeSessions()));
  assert.equal((await port.config()).available, true);
  const {id} = await port.open({source: 'a: 1'});
  assert.equal((await port.read(id)).source, 'a: 1');
  await assert.rejects(port.read('other'), {message: 'The YAML session is no longer active.'});
  await port.close(id);
});

test('external editing is on in the Plus renderer, off with an explicit zero and absent from the Mac App Store', () => {
  const flags = readFileSync(require.resolve('../config/feature-flags'), 'utf8');
  for (const [renderer, value, mas, expected] of [
    ['1', undefined, false, true], ['1', '0', false, false], ['0', undefined, false, false], ['1', '1', true, false]
  ]) {
    const exports = {};
    runInNewContext(flags, {exports, require, __dirname,
      process: {env: {TW_PLUS_DESKTOP_RENDERER: renderer, TW_PLUS_DESKTOP_EXTERNAL_EDITOR: value}, mas}});
    assert.equal(exports.externalEditor, expected);
  }
});
