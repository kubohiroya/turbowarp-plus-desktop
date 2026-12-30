const path = require('node:path');
const AbstractWindow = require('./abstract');

const ticketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const controlsChannel = 'tw-plus-popup:mode';
const editorOrigin = 'tw-editor://.';

// Dockview opens this empty page for a panel by itself, without a reservation, and fills it from the editor.
const panelURL = `${editorOrigin}/plus-gui/dockview-popout.html`;
const isPanelPopout = ({frameName, url, postBody}) =>
  url === panelURL && !postBody && !isReservedPopout(frameName);
const isReservedPopout = frameName => typeof frameName === 'string' && frameName.startsWith('tw-plus-');
const fromMainFrame = (event, contents, url) => {
  const frame = event.senderFrame;
  return frame && frame === contents.mainFrame && frame.origin === editorOrigin && frame.url === url;
};

class EditorPopoutWindow extends AbstractWindow {
  constructor (window, parentWindow, url, {opensPage = false, copies = false} = {}) {
    super({existingWindow: window, parentWindow});
    this.copies = copies;
    this.initialURL = opensPage ? url : 'about:blank';
    this.openingPage = opensPage;
    this.opensPage = opensPage;
    const contents = window.webContents;
    contents.ipc.on('tw-plus-popup:enabled', event => {
      event.returnValue = Boolean(fromMainFrame(event, contents, url));
    });
    const mode = () => window.isMinimized() ? 'minimized' : window.isMaximized() ? 'maximized' : 'normal';
    contents.ipc.handle(controlsChannel, (event, action) => {
      if (!fromMainFrame(event, contents, url)) return;
      if (action === 'maximize') window.maximize();
      else if (action === 'minimize') window.minimize();
      else if (action === 'restore') {
        if (window.isMinimized()) window.restore();
        if (window.isMaximized()) window.unmaximize();
      } else if (action !== undefined) return;
      return mode();
    });
    for (const event of ['maximize', 'unmaximize', 'minimize', 'restore']) {
      window.on(event, () => {
        if (!contents.isDestroyed() && contents.getURL() === url) contents.send(controlsChannel, mode());
      });
    }
    contents.on('will-frame-navigate', event => {
      if (!event.isMainFrame) event.preventDefault();
    });
    contents.on('will-redirect', event => event.preventDefault());
    contents.on('did-navigate-in-page', (_event, nextURL, isMainFrame) => {
      if (isMainFrame && nextURL !== url) window.destroy();
    });

    // Wait for Electron's initial about:blank navigation before loading the packaged document.
    const deadline = setTimeout(() => {
      if (!window.isDestroyed()) window.destroy();
    }, 5000).unref();
    window.once('closed', () => clearTimeout(deadline));
    if (opensPage) {
      contents.once('did-finish-load', () => {
        clearTimeout(deadline);
        if (!window.isDestroyed()) this.show();
      });
      return;
    }
    const loadChild = () => {
      if (contents.getURL() !== 'about:blank' || contents.isLoadingMainFrame()) return;
      contents.removeListener('did-stop-loading', loadChild);
      setImmediate(() => {
        if (window.isDestroyed()) return;
        this.loadURL(url).then(() => {
          clearTimeout(deadline);
          if (!window.isDestroyed()) this.show();
        }).catch(error => {
          if (!window.isDestroyed()) {
            console.error('Could not load the detached editor panel:', error);
            window.destroy();
          }
        });
      });
    };
    contents.on('did-stop-loading', loadChild);
    loadChild();
  }

  handleWindowOpen () {
    return {action: 'deny'};
  }

  handleWillNavigate (event, url) {
    // The first load of a window that opens its page by itself. Nothing may follow it.
    const opening = this.openingPage && url === this.initialURL;
    this.openingPage = false;
    if (opening) return;
    if (url !== 'about:blank' || this.initialURL !== 'about:blank') event.preventDefault();
    // Dockview has taken its panel back by now, which leaves the window empty.
    if (this.opensPage) setImmediate(() => { if (!this.window.isDestroyed()) this.window.destroy(); });
  }

  handlePermissionCheck () {
    return false;
  }

  async handlePermissionRequest (permission) {
    // Writing only, as in the editor. Chat copies its invitation link.
    return this.copies && permission === 'clipboard-sanitized-write';
  }

  isPopup () {
    return true;
  }
}

function installEditorPopouts (editor, editorURL, enabled) {
  editorURL.searchParams.set('twPlusStandardLayout', '1');
  if (enabled.has('backpack')) editorURL.searchParams.set('twPlusBackpackPopout', '1');
  if (enabled.has('stage')) editorURL.searchParams.set('twPlusStagePopout', '1');
  if (enabled.has('sprite-list')) editorURL.searchParams.set('twPlusSpriteListPopout', '1');
  if (enabled.has('sprite-properties')) {
    editorURL.searchParams.set('twPlusTargetPanelsPopout', '1');
    editorURL.searchParams.set('twPlusSpriteProperties', '1');
    // The properties panel uses the editor's layout menu to reveal its undock control.
    editorURL.searchParams.set('twPlusWindowLayout', '1');
  }
  if (enabled.has('code')) editorURL.searchParams.set('twPlusCodePopout', '1');
  if (enabled.has('palette')) editorURL.searchParams.set('twPlusPalettePopout', '1');
  if (enabled.has('pair')) editorURL.searchParams.set('twPlusPairPopout', '1');
  if (enabled.has('variables')) editorURL.searchParams.set('twPlusVariablesPopout', '1');
  if (enabled.has('chat')) editorURL.searchParams.set('twPlusChatPopout', '1');
  if (enabled.has('problems')) editorURL.searchParams.set('twPlusProblemsPopout', '1');
  if (enabled.has('server-compiler')) editorURL.searchParams.set('twPlusServerCompilerPopout', '1');

  const parent = editor.window;
  const contents = parent.webContents;
  // The editor puts the chosen layout in its URL without loading the page again.
  const editorURLs = ['1', '0'].map(layout => {
    const url = new URL(editorURL);
    url.searchParams.set('twPlusStandardLayout', layout);
    return url.href;
  });
  const reservations = new Map();
  const children = new Map();
  editor.hasOpenPopouts = () => children.size > 0;
  const clearReservation = frameName => {
    clearTimeout(reservations.get(frameName)?.expiry);
    reservations.delete(frameName);
  };
  const close = () => {
    for (const frameName of reservations.keys()) clearReservation(frameName);
    for (const {window} of children.values()) {
      if (!window.isDestroyed()) window.destroy();
    }
  };

  editor.ipc.on('reserve-editor-popout', (event, kind, ticket) => {
    if (!editorURLs.some(url => fromMainFrame(event, contents, url)) || !enabled.has(kind) ||
        kind === 'dockview' || typeof ticket !== 'string' || !ticketPattern.test(ticket)) {
      event.returnValue = false;
      return;
    }
    const frameName = `tw-plus-${kind}-${ticket}`;
    const count = [...reservations.values(), ...children.values()].filter(item => item.kind === kind).length;
    if (reservations.has(frameName) || children.has(frameName) || count >= (kind === 'code' ? 2 : 1)) {
      event.returnValue = false;
      return;
    }
    reservations.set(frameName, {kind, ticket, expiry: setTimeout(() => clearReservation(frameName), 5000).unref()});
    event.returnValue = true;
  });
  contents.on('did-create-window', (window, details) => {
    const {frameName, url: initialURL, postBody} = details;
    if (isPanelPopout(details)) {
      // The open handler cannot see which frame asked. A frame inside the editor must not open panel windows.
      if (window.webContents.opener !== contents.mainFrame) {
        window.destroy();
        return;
      }
      children.set(window, {kind: 'dockview', window});
      window.once('closed', () => children.delete(window));
      new EditorPopoutWindow(window, parent, panelURL, {opensPage: true});
      return;
    }
    if (!isReservedPopout(frameName)) return;
    const reservation = reservations.get(frameName);
    if (!reservation?.consumed || initialURL !== 'about:blank' || postBody) {
      window.destroy();
      return;
    }
    const {kind} = reservation;
    const url = new URL(`${kind}-popout.html`, editorURL);
    url.hash = reservation.ticket;
    clearReservation(frameName);
    children.set(frameName, {kind, window});
    window.once('closed', () => children.delete(frameName));
    new EditorPopoutWindow(window, parent, url.href, {copies: kind === 'chat'});
  });
  let currentURL = editorURL.href;
  contents.on('did-start-navigation', event => {
    if (!event.isMainFrame) return;
    // The editor uses the History API for modal state without changing its URL. Another layout starts without windows.
    if (!event.isSameDocument || event.url !== currentURL) close();
    currentURL = event.url;
  });
  parent.once('closed', close);

  return details => {
    if (!editorURLs.includes(contents.getURL())) return {action: 'deny'};
    if (isPanelPopout(details)) {
      if (!enabled.has('dockview')) return {action: 'deny'};
    } else {
      const reservation = reservations.get(details.frameName);
      if (!reservation || reservation.consumed || details.url !== 'about:blank' || details.postBody) {
        return {action: 'deny'};
      }
      reservation.consumed = true;
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        show: false,
        webPreferences: {
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
          preload: path.resolve(__dirname, '../../src-preload/editor-popout.js')
        }
      }
    };
  };
}

module.exports = {installEditorPopouts, isPanelPopout, isReservedPopout};
