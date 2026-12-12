const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BrowserWindow, protocol} = require('electron');
const {installLocalExtensionDevelopment} = require('../../src-main/local-extension-development');

const root = process.argv[2];
const origin = 'tw-editor://./plus-gui/gui.html';
const sha = value => createHash('sha256').update(value).digest('hex');
app.setPath('userData', path.join(root, 'profile'));
app.setPath('sessionData', path.join(root, 'session'));
app.disableHardwareAcceleration();
app.dock?.hide();
protocol.registerSchemesAsPrivileged([{scheme: 'tw-editor', privileges: {standard: true, secure: true}}]);

async function build (directory, code) {
  const dist = path.join(directory, 'dist');
  await fs.mkdir(dist, {recursive: true});
  await fs.mkdir(path.join(directory, 'src'), {recursive: true});
  await fs.writeFile(path.join(directory, 'src/extension.ts'), '// source');
  const api = JSON.stringify({formatVersion: 1, id: 'fixture', blocks: [], menus: []});
  const map = JSON.stringify({version: 3, file: 'fixture.js', sources: ['src/extension.ts'], names: [], mappings: 'AAAA'});
  await fs.writeFile(path.join(dist, 'fixture.js'), code);
  await fs.writeFile(path.join(dist, 'extension-manifest.json'), api);
  await fs.writeFile(path.join(dist, 'fixture.js.map'), map);
  await fs.writeFile(path.join(dist, 'extension-development.json'), JSON.stringify({formatVersion: 1, id: 'fixture',
    bundle: {file: 'fixture.js', sha256: sha(code)}, api: {file: 'extension-manifest.json', sha256: sha(api)},
    sourceMap: {file: 'fixture.js.map', sha256: sha(map)}}));
}

async function verify () {
  const preload = path.join(root, 'preload.cjs');
  await fs.writeFile(preload, `const {contextBridge, ipcRenderer} = require('electron');
const events = {builds: [], stopped: []};
ipcRenderer.on('local-extension-build', (_event, value) => events.builds.push(value));
ipcRenderer.on('local-extension-stopped', (_event, value) => events.stopped.push(value));
contextBridge.exposeInMainWorld('boundaryHost', {
  invoke: (name, ...args) => ipcRenderer.invoke('local-extension-' + name, ...args),
  events: () => events
});`);
  protocol.handle('tw-editor', () => new Response('<!doctype html><title>Headless IPC verification</title>',
    {headers: {'content-type': 'text/html'}}));
  const selected = path.join(root, 'selected');
  const other = path.join(root, 'other');
  const replacement = path.join(root, 'replacement');
  await build(selected, 'approved build');
  await build(other, 'other window build');
  await build(replacement, 'unapproved replacement');
  const windows = [];
  const opened = [];
  const open = async directory => {
    const window = new BrowserWindow({show: false, focusable: false,
      webPreferences: {preload, sandbox: true, contextIsolation: true, backgroundThrottling: false}});
    windows.push(window);
    window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    installLocalExtensionDevelopment(window.webContents.mainFrame.ipc, window.webContents,
      {chooseDirectory: async () => directory, confirm: async () => true, intervalMs: 20,
        sourceEditor: async location => opened.push(location)});
    await window.loadURL(origin);
    return window;
  };
  const invoke = (window, name, ...args) => window.webContents.executeJavaScript(
    `window.boundaryHost.invoke(${[name, ...args].map(value => JSON.stringify(value)).join(',')})`);
  const events = window => window.webContents.executeJavaScript('window.boundaryHost.events()');
  const owner = await open(selected);
  const stranger = await open(other);
  try {
    const first = await invoke(owner, 'start');
    const second = await invoke(stranger, 'start');
    assert.notEqual(first.session, second.session);
    assert.equal(await invoke(owner, 'retain-diagnostics', first.session, first.sha256, first.sourceMapSHA256, false), true);
    assert.equal(await invoke(owner, 'retain-diagnostics', first.session, first.sha256, first.sourceMapSHA256, true), true);
    assert.deepEqual(await invoke(owner, 'resolve-diagnostic', first.session, first.sha256, first.sourceMapSHA256, 1, 1),
      {file: 'src/extension.ts', line: 1, column: 1});
    const location = {sha256: first.sha256, file: 'src/extension.ts', line: 1, column: 1};
    assert.equal(await invoke(owner, 'open-source', first.session, location), true);
    assert.deepEqual(opened, [{file: path.join(await fs.realpath(selected), 'src/extension.ts'), line: 1, column: 1}]);
    assert.equal(await invoke(stranger, 'open-source', first.session, location), false);
    assert.equal(await invoke(owner, 'open-source', first.session, {...location, file: 'command:run'}), false);
    assert.equal(await invoke(owner, 'open-source', first.session, {...location, sha256: 'a'.repeat(64)}), false);
    assert.equal(opened.length, 1);
    assert.equal(await invoke(stranger, 'authorize', first.session, 'fixture', first.sha256), false);
    assert.equal(await invoke(stranger, 'retain-diagnostics', first.session, first.sha256, first.sourceMapSHA256, false), false);
    assert.equal(await invoke(stranger, 'resolve-diagnostic', first.session, first.sha256, first.sourceMapSHA256, 1, 1), null);
    await assert.rejects(invoke(stranger, 'set-enabled', first.session, false), /LOCAL_EXTENSION_UNAVAILABLE/u);
    await invoke(stranger, 'stop', first.session);
    assert.equal(await invoke(owner, 'authorize', first.session, 'fixture', first.sha256), true);
    for (const coordinates of [[0, 1], [1, -1], ['1', 1], [1, {}], [99999999, 1]]) {
      assert.equal(await invoke(owner, 'resolve-diagnostic', first.session, first.sha256, first.sourceMapSHA256,
        ...coordinates), null);
    }
    assert.equal(await invoke(owner, 'resolve-diagnostic', first.session, 'a'.repeat(64), first.sourceMapSHA256, 1, 1), null);
    await fs.rename(selected, selected + '.displaced');
    await fs.symlink(replacement, selected, 'dir');
    const deadline = Date.now() + 5000;
    let received;
    do { received = await events(owner); if (!received.stopped.length) await delay(20); }
    while (!received.stopped.length && Date.now() < deadline);
    assert.deepEqual(received.stopped, [{session: first.session, code: 'LOCAL_EXTENSION_BOUNDARY'}]);
    assert.deepEqual(received.builds, []);
    await assert.rejects(invoke(owner, 'open-source', first.session, location), /LOCAL_EXTENSION_BOUNDARY/u);
    assert.equal(opened.length, 1);
    assert.equal(await invoke(owner, 'authorize', first.session, 'fixture', first.sha256), false);
    assert.equal(await invoke(stranger, 'authorize', second.session, 'fixture', second.sha256), true);
    await stranger.loadURL('tw-editor://./other.html');
    await assert.rejects(invoke(stranger, 'authorize', second.session, 'fixture', second.sha256),
      /LOCAL_EXTENSION_UNAVAILABLE|No handler registered/u);
    const preferences = owner.webContents.getLastWebPreferences();
    const result = {electron: process.versions.electron, windowsHidden: windows.every(window => !window.isVisible() && !window.isFocused()),
      sandboxEnabled: preferences.sandbox, contextIsolation: preferences.contextIsolation,
      sourceNavigationValidated: true, noIDEProcessLaunched: true, crossWindowTokensDenied: true, invalidDiagnosticsDenied: true, replacedRootStopped: true,
      noReplacementBuildDelivered: true, navigationRevokedAuthority: true};
    process.stdout.write('DEVELOPMENT_BOUNDARY_RESULT ' + JSON.stringify(result) + '\n');
  } finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
  }
}

app.whenReady().then(verify).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
