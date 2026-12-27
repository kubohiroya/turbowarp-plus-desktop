const path = require('node:path');
const {pathToFileURL} = require('node:url');

const page = path.resolve(__dirname, '../../src-renderer/publication/confirm.html');
const preload = path.resolve(__dirname, '../../src-preload/publication.js');

// The editor requests a publication but never owns the approval surface or its IPC.
function confirmPublication (parent, intent, login, signal, ja, Window = require('electron').BrowserWindow) {
  if (signal.aborted || parent.isDestroyed()) return Promise.resolve(false);
  const win = new Window({
    parent, modal: true, show: false, title: ja ? 'GitHub への送信内容' : 'Review GitHub publication',
    width: 640, height: intent.issue ? 710 : intent.goal === 'merge' ? 650 : 578, minWidth: 380, minHeight: 465, useContentSize: true,
    autoHideMenuBar: true, minimizable: false, fullscreenable: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
      partition: 'tw-plus-publication-confirmation', preload
    }
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({action: 'deny'}));
  contents.on('will-navigate', event => event.preventDefault());
  return new Promise((resolve, reject) => {
    let settled = false;
    let ready = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      parent.removeListener('closed', cancel);
      if (!win.isDestroyed()) win.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => finish(false);
    signal.addEventListener('abort', cancel, {once: true});
    parent.once('closed', cancel);
    win.once('closed', cancel);
    contents.once('render-process-gone', cancel);
    contents.on('did-start-navigation', () => { if (ready) cancel(); });
    contents.ipc.on('publication-choice', (event, choice) => {
      if (!ready || settled || signal.aborted || event.sender !== contents ||
          event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== pathToFileURL(page).href) return;
      if (choice === 'cancel') return cancel();
      if (choice === 'memory' || choice === 'encrypted') finish(choice === 'memory' ? true : 'encrypted');
    });
    win.loadFile(page).then(() => {
      if (settled) return;
      if (contents.getURL() !== pathToFileURL(page).href || signal.aborted) return cancel();
      ready = true;
      contents.send('publication-summary', {intent, login, ja: Boolean(ja)});
      win.show();
    }).catch(error => finish(false, error));
  });
}

module.exports = {confirmPublication};
