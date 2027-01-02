const {contextBridge, ipcRenderer} = require('electron');

let mergePlanReader;
const mergePlanShare = {
  async start (project, read) {
    if (mergePlanReader) return null;
    const listener = async (_event, requestId, tool, args) => {
      try {
        ipcRenderer.send('merge-plan-mcp-result', requestId, true, await read(tool, args));
      } catch (error) {
        ipcRenderer.send('merge-plan-mcp-result', requestId, false, String(error?.message ?? 'The project is unavailable.'));
      }
    };
    const reader = mergePlanReader = {listener};
    ipcRenderer.on('merge-plan-mcp-read', listener);
    try {
      const connection = await ipcRenderer.invoke('merge-plan-mcp-start', project);
      reader.token = connection?.token;
      return connection;
    } finally {
      if (!reader.token) {
        ipcRenderer.removeListener('merge-plan-mcp-read', listener);
        mergePlanReader = undefined;
      }
    }
  },
  async stop (token) {
    if (mergePlanReader?.token !== token) return;
    ipcRenderer.removeListener('merge-plan-mcp-read', mergePlanReader.listener);
    mergePlanReader = undefined;
    await ipcRenderer.invoke('merge-plan-mcp-stop', token);
  }
};

const subscribe = (name, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(name, listener);
  return () => { ipcRenderer.removeListener(name, listener); };
};

const localGit = {
  getConnection: () => ipcRenderer.invoke('local-git-connection'),
  getState: () => ipcRenderer.invoke('local-git-state'),
  begin: (remember = false) => ipcRenderer.invoke('local-git-begin', remember),
  finish: () => ipcRenderer.invoke('local-git-finish'),
  restore: () => ipcRenderer.invoke('local-git-restore'),
  authorizeRepository: (remote, write = false, review = false, issues = false) =>
    ipcRenderer.invoke('local-git-authorize', remote, write, review, issues),
  getSession: () => ipcRenderer.invoke('local-git-session'),
  disconnect: () => ipcRenderer.invoke('local-git-disconnect')
};

// Capture the session per dialog. Changing the representative must not redirect an existing job.
const publicationFor = id => ({
  capabilities: () => ipcRenderer.invoke('local-git-publication-capabilities'),
  repository: remote => ipcRenderer.invoke('local-git-publication-repository', remote, id),
  stackParent: (remote, number) => ipcRenderer.invoke('local-git-publication-stack-parent', remote, number, id),
  enqueue: intent => ipcRenderer.invoke('local-git-publication-enqueue', intent, id),
  get: target => ipcRenderer.invoke('local-git-publication-get', target, id),
  advance: target => ipcRenderer.invoke('local-git-publication-advance', target, id)
});

const externalEditor = async (name, argument) => {
  const result = await ipcRenderer.invoke(`external-editor-${name}`, argument);
  if (result.error) throw new Error(result.error);
  return result.value;
};

contextBridge.exposeInMainWorld('EditorPreload', {
  githubExtensionSource: ipcRenderer.sendSync('github-extension-source-enabled') === true ? {
    environment: () => ipcRenderer.invoke('github-extension-source-environment'),
    begin: request => ipcRenderer.invoke('github-extension-source-begin', request),
    prepare: request => ipcRenderer.invoke('github-extension-source-prepare', request),
    build: job => ipcRenderer.invoke('github-extension-source-build', job),
    status: job => ipcRenderer.invoke('github-extension-source-status', job),
    result: job => ipcRenderer.invoke('github-extension-source-result', job),
    cancel: job => ipcRenderer.invoke('github-extension-source-cancel', job)
  } : null,
  localGitAccounts: ipcRenderer.sendSync('pair-git-enabled') === true ? {
    create: () => ipcRenderer.invoke('pair-git-create'),
    begin: slot => ipcRenderer.invoke('pair-git-begin', slot),
    finish: slot => ipcRenderer.invoke('pair-git-finish', slot),
    authorizeRepository: (slot, remote, write = false, review = false, issues = false) =>
      ipcRenderer.invoke('pair-git-authorizeRepository', slot, remote, write, review, issues),
    getSession: slot => ipcRenderer.invoke('pair-git-getSession', slot),
    disconnect: slot => ipcRenderer.invoke('pair-git-disconnect', slot)
  } : null,
  ...(ipcRenderer.sendSync('merge-plan-mcp-enabled') === true && {mergePlanShare}),
  localEditorAddons: ipcRenderer.sendSync('local-editor-addon-enabled') === true ? {
    list: () => ipcRenderer.invoke('local-editor-addon-list'),
    start: () => ipcRenderer.invoke('local-editor-addon-start'),
    setEnabled: (token, enabled) => ipcRenderer.invoke('local-editor-addon-set-enabled', token, enabled),
    setSettings: (token, revision, changes) => ipcRenderer.invoke('local-editor-addon-set-settings', token, revision, changes),
    remove: token => ipcRenderer.invoke('local-editor-addon-remove', token),
    onChange: listener => subscribe('local-editor-addon-change', listener),
    onRuntime: listener => subscribe('local-editor-addon-runtime', listener),
    ready: () => ipcRenderer.invoke('local-editor-addon-ready'),
    prepared: (runtimeId, success) => ipcRenderer.invoke('local-editor-addon-prepared', runtimeId, success)
  } : null,
  localExtensions: ipcRenderer.sendSync('local-extension-development-enabled') === true ? {
    sourceBuild: ipcRenderer.sendSync('local-extension-source-build-enabled') === true,
    start: mode => ipcRenderer.invoke('local-extension-start', mode),
    cancelStart: () => ipcRenderer.invoke('local-extension-cancel-start'),
    authorize: (session, id, sha256) => ipcRenderer.invoke('local-extension-authorize', session, id, sha256),
    retainDiagnostics: (...args) => ipcRenderer.invoke('local-extension-retain-diagnostics', ...args),
    resolveDiagnostic: (...args) => ipcRenderer.invoke('local-extension-resolve-diagnostic', ...args),
    openSource: ipcRenderer.sendSync('local-extension-source-navigation-enabled') === true ?
      (session, location) => ipcRenderer.invoke('local-extension-open-source', session, location) : undefined,
    setEnabled: (session, enabled) => ipcRenderer.invoke('local-extension-set-enabled', session, enabled),
    stop: session => ipcRenderer.invoke('local-extension-stop', session),
    onBuild: callback => subscribe('local-extension-build', callback),
    onArtifacts: callback => subscribe('local-extension-artifacts', callback),
    onStopped: callback => subscribe('local-extension-stopped', callback)
  } : null,
  ...(ipcRenderer.sendSync('local-git-author-enabled') === true && {
    localGitAuthor: () => ipcRenderer.invoke('local-git-author')
  }),
  localGit: ipcRenderer.sendSync('local-git-enabled') === true ? localGit : null,
  localGitAuth: ipcRenderer.sendSync('local-git-auth-enabled') === true ? {
    ...localGit,
    getAuthMethods: remote => ipcRenderer.invoke('local-git-auth-methods', remote),
    connectPersonalAccessToken: (remote, remember = false) =>
      ipcRenderer.invoke('local-git-connect-personal-access-token', remote, remember),
    connectGitCredential: (remote, login) => ipcRenderer.invoke('local-git-connect-git-credential', remote, login)
  } : null,
  localGitCreation: ipcRenderer.sendSync('local-git-creation-enabled') === true ? {
    getConnection: () => ipcRenderer.invoke('local-git-creation-connection'),
    begin: () => ipcRenderer.invoke('local-git-creation-begin'),
    finish: () => ipcRenderer.invoke('local-git-creation-finish'),
    getGrant: () => ipcRenderer.invoke('local-git-creation-grant'),
    authorizeInitialPush: (operationId, repositoryId) => ipcRenderer.invoke('local-git-creation-initial-push', operationId, repositoryId),
    revokeInitialPush: (operationId, repositoryId, bearer) =>
      ipcRenderer.invoke('local-git-creation-revoke-initial-push', operationId, repositoryId, bearer),
    inspectUnknown: operationId => ipcRenderer.invoke('local-git-creation-inspect-unknown', operationId),
    inspectCreation: operationId => ipcRenderer.invoke('local-git-creation-inspect-operation', operationId),
    adoptUnknown: (operationId, repositoryId) => ipcRenderer.invoke('local-git-creation-adopt-unknown', operationId, repositoryId),
    disconnect: () => ipcRenderer.invoke('local-git-creation-disconnect')
  } : null,
  localGitPublication: ipcRenderer.sendSync('local-git-publication-enabled') === true ? {
    ...publicationFor(),
    forSession: id => {
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) throw new Error('FORBIDDEN');
      return publicationFor(id);
    }
  } : null,
  ...(ipcRenderer.sendSync('editor-popouts-enabled') === true && {
    reservePopout: (kind, ticket) => ipcRenderer.sendSync('reserve-editor-popout', kind, ticket)
  }),
  // Renames the open project folder: the user picks it in an OS dialog of the main process, which renames it only when
  // it carries `currentName`. Resolves to {renamed: true, name} or {renamed: false, reason}.
  projectFolderRename: ipcRenderer.sendSync('project-folder-rename-enabled') === true ? {
    rename: (currentName, newName) => ipcRenderer.invoke('project-folder-rename', currentName, newName)
  } : null,
  // Opens a file of the project folder in the default app. The main process finds it by its place in a folder the user
  // picked, and resolves to false for a kind of file it does not open.
  openProjectFile: ipcRenderer.sendSync('open-project-file-enabled') === true ?
    ({path, size, lastModified}) => ipcRenderer.invoke('open-project-file', {path, size, lastModified}) : null,
  // Only saved entries are launched, by ID. Applications are chosen and confirmed in OS dialogs of the main process.
  aiAgents: ipcRenderer.sendSync('ai-agents-enabled') === true ? {
    list: () => ipcRenderer.invoke('ai-agents-list'),
    context: () => ipcRenderer.invoke('ai-agents-context'),
    chooseContext: kind => ipcRenderer.invoke('ai-agents-choose-context', kind),
    chooseApp: () => ipcRenderer.invoke('ai-agents-choose-app'),
    save: (revision, entries) => ipcRenderer.invoke('ai-agents-save', revision, entries),
    launch: id => ipcRenderer.invoke('ai-agents-launch', id)
  } : null,
  workspaceProjectKey: (id) => ipcRenderer.sendSync('workspace-project-key', id),
  workspaceLayouts: ipcRenderer.sendSync('workspace-layouts-enabled') === true ? {
    read: key => ipcRenderer.invoke('read-dockview-layout', key),
    // {layout, savedAt?} or null. savedAt is missing for layouts saved before Desktop kept it.
    readRecord: key => ipcRenderer.invoke('read-dockview-layout-record', key),
    write: (key, layout) => ipcRenderer.invoke('write-dockview-layout', key, layout)
  } : null,
  externalYaml: ipcRenderer.sendSync('external-yaml-enabled') === true ? {
    open: () => ipcRenderer.invoke('open-external-yaml'),
    save: (id, revision, source) => ipcRenderer.invoke('save-external-yaml', id, revision, source),
    close: id => ipcRenderer.invoke('close-external-yaml', id)
  } : null,
  // Opens a working copy of an embedded document in VS Code. Paths and the application stay in the main process.
  externalEditor: ipcRenderer.sendSync('external-editor-enabled') === true ? {
    config: () => externalEditor('config'),
    open: input => externalEditor('open', input),
    reopen: id => externalEditor('reopen', id),
    read: id => externalEditor('read', id),
    close: id => externalEditor('close', id)
  } : null,
  projectJSONTransfer: ipcRenderer.sendSync('project-json-transfer-enabled') === true,
  projectAssetTransfer: ipcRenderer.sendSync('project-asset-transfer-enabled') === true ? {
    stage: (kind, bytes) => ipcRenderer.invoke('stage-transfer-asset', kind, bytes),
    read: (transferId, asset) => ipcRenderer.invoke('read-transfer-asset', transferId, asset),
    discard: transferId => ipcRenderer.invoke('discard-transfer-asset', transferId)
  } : null,
  isInitiallyFullscreen: () => ipcRenderer.sendSync('is-initially-fullscreen'),
  getInitialFile: () => ipcRenderer.invoke('get-initial-file'),
  getFile: (id) => ipcRenderer.invoke('get-file', id),
  openedFile: (id) => ipcRenderer.invoke('opened-file', id),
  closedFile: () => ipcRenderer.invoke('closed-file'),
  dropPermissions: () => ipcRenderer.invoke('drop-permissions'),
  showSaveFilePicker: (suggestedName) => ipcRenderer.invoke('show-save-file-picker', suggestedName),
  showOpenFilePicker: () => ipcRenderer.invoke('show-open-file-picker'),
  setLocale: (locale) => ipcRenderer.sendSync('set-locale', locale),
  setChanged: (changed) => ipcRenderer.invoke('set-changed', changed),
  openNewWindow: () => ipcRenderer.invoke('open-new-window'),
  openAddonSettings: (search) => ipcRenderer.invoke('open-addon-settings', search),
  openPackager: () => ipcRenderer.invoke('open-packager'),
  openDesktopSettings: () => ipcRenderer.invoke('open-desktop-settings'),
  openPrivacy: () => ipcRenderer.invoke('open-privacy'),
  openAbout: () => ipcRenderer.invoke('open-about'),
  getPreferredMediaDevices: () => ipcRenderer.invoke('get-preferred-media-devices'),
  getAdvancedCustomizations: () => ipcRenderer.invoke('get-advanced-customizations'),
  setExportForPackager: (callback) => {
    exportForPackager = callback;
  },
  setIsFullScreen: (isFullScreen) => ipcRenderer.invoke('set-is-full-screen', isFullScreen)
});

let exportForPackager = () => Promise.reject(new Error('exportForPackager missing'));

ipcRenderer.on('export-project-to-port', (e) => {
  const port = e.ports[0];
  exportForPackager()
    .then(({data, name}) => {
      port.postMessage({ data, name });
    })
    .catch((error) => {
      console.error(error);
      port.postMessage({ error: true });
    });
});

window.addEventListener('message', (e) => {
  if (e.source === window) {
    const data = e.data;
    if (data && typeof data.ipcStartWriteStream === 'string') {
      ipcRenderer.postMessage('start-write-stream', data.ipcStartWriteStream, e.ports);
    }
  }
});

ipcRenderer.on('enumerate-media-devices', (e) => {
  navigator.mediaDevices.enumerateDevices()
    .then((devices) => {
      e.sender.send('enumerated-media-devices', {
        devices: devices.map((device) => ({
          deviceId: device.deviceId,
          kind: device.kind,
          label: device.label
        }))
      });
    })
    .catch((error) => {
      console.error(error);
      e.sender.send('enumerated-media-devices', {
        error: `${error}`
      });
    });
});

contextBridge.exposeInMainWorld('PromptsPreload', {
  alert: (message) => ipcRenderer.sendSync('alert', message),
  confirm: (message) => ipcRenderer.sendSync('confirm', message),
});

if (ipcRenderer.sendSync('project-process-mode')) {
  const {webUtils} = require('electron');
  document.addEventListener('drop', event => {
    if (!event.isTrusted) return;
    const paths = [...event.dataTransfer.files].map(file => webUtils.getPathForFile(file))
      .filter(path => /\.(sb3|sb2|sb)$/i.test(path));
    if (!paths.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void ipcRenderer.invoke('open-dropped-projects', paths);
  }, {capture: true});
}

// In some Linux environments, people may try to drag & drop files that we don't have access to.
// Remove when https://github.com/electron/electron/issues/30650 is fixed.
if (navigator.userAgent.includes('Linux')) {
  document.addEventListener('drop', (e) => {
    if (e.isTrusted) {
      for (const file of e.dataTransfer.files) {
        // Using webUtils is safe as we don't have a legacy build for Linux
        const {webUtils} = require('electron');
        const path = webUtils.getPathForFile(file);
        ipcRenderer.invoke('check-drag-and-drop-path', path);
      }
    }
  }, {
    capture: true
  });
}
