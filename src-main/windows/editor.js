const {existsSync} = require('node:fs');
const fsPromises = require('fs/promises');
const path = require('path');
const nodeURL = require('url');
const zlib = require('zlib');
const nodeCrypto = require('crypto');
const {app, dialog, safeStorage} = require('electron');
const ProjectRunningWindow = require('./project-running-window');
const AddonsWindow = require('./addons');
const DesktopSettingsWindow = require('./desktop-settings');
const PrivacyWindow = require('./privacy');
const AboutWindow = require('./about');
const PackagerWindow = require('./packager');
const {createAtomicWriteStream} = require('../atomic-write-stream');
const {assertStandardRendererCanOverwrite, denialCode} = require('../standard-renderer-save');
const {translate, updateLocale, getStrings, getLocale} = require('../l10n');
const {APP_NAME} = require('../brand');
const prompts = require('../prompts');
const settings = require('../settings');
const privilegedFetch = require('../fetch');
const RichPresence = require('../rich-presence.js');
const FileAccessWindow = require('./file-access-window.js');
const ExtensionDocumentationWindow = require('./extension-documentation.js');
const SecurityPromptWindow = require('./security-prompt');
const projectProcess = require('../project-process');
const {isSB3} = require('../project-lock');
const {workspaceProjectKey} = require('../workspace-project-key');
const {validDockviewLayout, validDockviewKey} = require('../dockview-layout-store');
const {ExternalYamlFiles} = require('../external-yaml-files');
const {createExternalEditorStore, installExternalEditor} = require('../external-editor');
const {createAgentStore, createAiAgents} = require('../ai-agents');
const {createProjectFolderRename} = require('../project-folder-rename');
const {installMergePlanMcp} = require('../merge-plan-mcp-ipc');
const {createCredentialStore} = require('../local-git/credential-store');
const {installEditorGit, isTrustedEditorGitEvent} = require('../local-git/editor-ipc');
const {installLocalExtensionDevelopment} = require('../local-extension-development');
const {createVSCodeSourceEditor} = require('../development-source-editor');
const {createStandardExtensionBuilder} = require('../standard-extension-source-build');
const {installGitHubExtensionSourceJobs} = require('../github-extension-source-jobs');
const isTestRunWindow = details => details.frameName === 'tw-plus-test-run' && details.url === 'about:blank' && !details.postBody;
const {installRepositoryCreation, loadCreationContract} = require('../local-git/repository-creation-ipc');
const {createRepositoryCreationJournal} = require('../local-git/repository-creation-journal');
const {createPublicationJournal, loadPublicationContract, publicationCapabilities} = require('../local-git/publication');
const {createPersonalTokenPrompt} = require('../local-git/personal-token-prompt');
const {createGitCredentialHelper} = require('../local-git/git-credential-helper');
const {PERSONAL_TOKEN} = require('../local-git/service');
const {installEditorPopouts, isReservedPopout} = require('./editor-popouts');
const {plusRenderer, editorPopouts, projectJSONTransfer, projectAssetTransfer, externalYaml,
  gitPersonalAccessToken, gitCredentialHelper, aiAgents, mergePlanMcp, localExtensionSourceBuild,
  localExtensionSourceNavigation, githubExtensionSourceBuild, externalEditor} =
  require('../../config/feature-flags');

const sourceBuilder = localExtensionSourceBuild && createStandardExtensionBuilder({isPackaged: app.isPackaged});
const externalEditorSessions = createExternalEditorStore();
const rendererDirectory = plusRenderer ? 'plus-gui' : 'gui';
const gitEnabled = plusRenderer && !projectProcess.worker;
const gitClientIdOverride = process.env.TW_PLUS_DESKTOP_GIT_CLIENT_ID;
const gitClientId = /^[A-Za-z0-9_]+$/u.test(gitClientIdOverride ?? '') ? gitClientIdOverride : undefined;
// The GitHub API route groups of the loopback Git proxy, such as `pulls-read,review-threads,reviews-body`. Only
// `repository-rename` is on by default; an empty value turns every group off.
const gitGitHubApi = process.env.TW_PLUS_DESKTOP_GIT_GITHUB_API ?? 'repository-rename';
const gitTokenPrompt = gitEnabled && gitPersonalAccessToken ? createPersonalTokenPrompt() : undefined;
const credentialHelper = gitEnabled && gitCredentialHelper ? createGitCredentialHelper() : undefined;
const gitStore = gitEnabled && (gitClientId || gitTokenPrompt || credentialHelper)
  ? createCredentialStore({directory: app.getPath('userData'), clientId: gitClientId ?? PERSONAL_TOKEN, safeStorage}) : null;
// The regular credential provider never receives the account-level creation grant.
const creationClientId = process.env.TW_PLUS_DESKTOP_GITHUB_CREATE_CLIENT_ID;
const creationContract = gitEnabled && !process.mas && /^[A-Za-z0-9_]+$/u.test(creationClientId ?? '') &&
  loadCreationContract(process.env.TW_PLUS_DESKTOP_GITHUB_CREATE_AUTH_MODULE, app.isPackaged);
const creationJournal = creationContract && createRepositoryCreationJournal({
  directory: app.getPath('userData'), clientId: creationClientId, safeStorage
});
const publishCapabilities = gitEnabled && !process.mas && gitClientId &&
  publicationCapabilities(process.env.TW_PLUS_DESKTOP_GIT_PUBLICATION);
const publishContract = publishCapabilities &&
  loadPublicationContract(process.env.TW_PLUS_DESKTOP_GIT_PUBLICATION_MODULE_DIR, app.isPackaged);
const publishJournal = publishContract && createPublicationJournal({
  directory: app.getPath('userData'), clientId: gitClientId, safeStorage
});
// Every editor window and project process shares one list, kept beside the shared Desktop settings.
const agentStore = aiAgents ? createAgentStore(projectProcess.dataRoot) : null;
if (plusRenderer) {
  const rendererRoot = path.join(__dirname, '../../dist-renderer-webpack/editor', rendererDirectory);
  const buildInfoPath = path.join(rendererRoot, 'build-info.json');
  if (!existsSync(buildInfoPath) || !existsSync(path.join(rendererRoot, 'gui.html')) ||
      !existsSync(path.join(rendererRoot, 'addons.html')) ||
      [...editorPopouts].some(kind => !existsSync(path.join(rendererRoot, `${kind}-popout.html`))) ||
      require(buildInfoPath).editorRevision !== require('../../config/plus-renderer.json').editorRevision) {
    throw new Error('The pinned Plus renderer is missing or out of date. Run npm run webpack:plus before enabling it.');
  }
}

const TYPE_FILE = 'file';
const TYPE_URL = 'url';
const TYPE_SCRATCH = 'scratch';
const TYPE_SAMPLE = 'sample';

class OpenedFile {
  constructor (type, path) {
    /** @type {TYPE_FILE|TYPE_URL|TYPE_SCRATCH|TYPE_SAMPLE} */
    this.type = type;

    /**
     * Absolute file path or URL
     * @type {string}
     */
    this.path = path;
  }

  async read () {
    if (this.type === TYPE_FILE) {
      return {
        name: path.basename(this.path),
        data: await fsPromises.readFile(this.path)
      };
    }

    if (this.type === TYPE_URL) {
      const buffer = await privilegedFetch(this.path);
      return {
        name: decodeURIComponent(path.basename(this.path)),
        data: buffer
      };
    }

    if (this.type === TYPE_SCRATCH) {
      const metadata = await privilegedFetch.json(`https://api.scratch.mit.edu/projects/${this.path}`);
      const token = metadata.project_token;
      const title = metadata.title;

      const projectBuffer = await privilegedFetch(`https://projects.scratch.mit.edu/${this.path}?token=${token}`);
      return {
        name: title,
        data: projectBuffer
      };
    }

    if (this.type === TYPE_SAMPLE) {
      const sampleRoot = path.join(path.resolve(__dirname, '../../dist-extensions/samples'), '/');
      const resolvedPath = path.join(sampleRoot, this.path);
      if (resolvedPath.startsWith(sampleRoot)) {
        const compressedPath = `${resolvedPath}.br`;
        const compressedData = await fsPromises.readFile(compressedPath);

        // dist-extensions is all brotli'd; must decompress
        const decompressedData = await new Promise((resolve, reject) => {
          zlib.brotliDecompress(compressedData, (err, res) => {
            if (err) {
              reject(err);
            } else {
              resolve(res);
            }
          });
        });

        return {
          name: this.path,
          data: decompressedData
        };
      }
      throw new Error('Unsafe join');
    }

    throw new Error(`Unknown type: ${this.type}`);
  }
}

/**
 * @param {string} file
 * @param {string|null} workingDirectory
 * @returns {OpenedFile}
 */
const parseOpenedFile = (file, workingDirectory) => {
  let url;
  try {
    url = new URL(file);
  } catch (e) {
    // Error means it was not a valid full URL
  }

  if (url) {
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      // Scratch URLs require special treatment as they are not direct downloads.
      const scratchMatch = file.match(/^https?:\/\/scratch\.mit\.edu\/projects\/(\d+)\/?/);
      if (scratchMatch) {
        return new OpenedFile(TYPE_SCRATCH, scratchMatch[1]);
      }

      // Need to manually redirect extension samples to the copies we already have offline as the
      // fetching code will not go through web request handlers or custom protocols.
      const sampleMatch = file.match(/^https?:\/\/extensions\.turbowarp\.org\/samples\/(.+\.sb3)$/);
      if (sampleMatch) {
        return new OpenedFile(TYPE_SAMPLE, decodeURIComponent(sampleMatch[1]));
      }

      return new OpenedFile(TYPE_URL, file);
    }

    // Parse file:// URLs.
    // Notably we receive these in the flatpak version of the app when we can only access a file through
    // the XDG document portal instead of having direct access with eg. --filesystem=home
    if (url.protocol === 'file:') {
      let filePath;
      try {
        filePath = nodeURL.fileURLToPath(file);
      } catch (e) {
        // Very unlikely but possible
      }

      if (filePath) {
        return new OpenedFile(TYPE_FILE, path.resolve(workingDirectory, filePath));
      }
    }

    // Don't throw an error just because we don't recognize the URL protocol as
    // Windows paths look close enough to real URLs to be parsed successfully.
  }

  return new OpenedFile(TYPE_FILE, path.resolve(workingDirectory, file));
};

/**
 * @returns {Array<{path: string; app: string;}>}
 */
const getUnsafePaths = () => {
  if (process.platform !== 'win32') {
    // This problem doesn't really exist on other platforms
    return [];
  }

  const localPrograms = path.join(app.getPath('home'), 'AppData', 'Local', 'Programs');
  const appData = app.getPath('appData');
  return [
    // Current app, regardless of where it is installed or how modded it is
    {
      path: path.dirname(app.getPath('exe')),
      app: APP_NAME,
    },
    {
      path: app.getPath('userData'),
      app: APP_NAME,
    },

    // TurboWarp Desktop defaults
    {
      path: path.join(appData, 'turbowarp-desktop'),
      app: 'TurboWarp Desktop'
    },
    {
      path: path.join(localPrograms, 'TurboWarp'),
      app: 'TurboWarp Desktop'
    },

    // Scratch Desktop defaults
    {
      path: path.join(appData, 'Scratch'),
      app: 'Scratch Desktop'
    },
    {
      path: path.join(localPrograms, 'Scratch 3'),
      app: 'Scratch Desktop'
    }
  ];
};

/**
 * @param {string} parent
 * @param {string} child
 * @returns {boolean}
 */
const isChildPath = (parent, child) => {
  const relative = path.relative(parent, child);
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/**
 * @returns {string} A unique string.
 */
const generateFileId = () => {
  // Note that we can't use the randomUUID from web crypto as we need to support Electron 22.
  return `desktop_file_id{${nodeCrypto.randomUUID()}}`;
};

class EditorWindow extends ProjectRunningWindow {
  /**
   * @param {OpenedFile|null} initialFile
   * @param {boolean} isInitiallyFullscreen
   */
  constructor (initialFile, isInitiallyFullscreen) {
    super();

    /**
     * Ideally we would revoke access after loading a new project, but our file handle handling in
     * the GUI isn't robust enough for that yet. We do at least use random file handle IDs which
     * makes it much harder for malicious code in the renderer process to enumerate all previously
     * opened IDs and overwrite them.
     * @type {Map<string, OpenedFile>}
     */
    this.openedFiles = new Map();
    this.activeFileId = null;

    if (initialFile !== null) {
      this.activeFileId = generateFileId();
      if (projectProcess.worker) initialFile.lease = projectProcess.initialLease();
      this.openedFiles.set(this.activeFileId, initialFile);
    }

    this.openedProjectAt = Date.now();

    /**
     * @param {string} id
     * @returns {OpenedFile}
     * @throws if invalid ID
     */
    const getFileById = (id) => {
      if (!this.openedFiles.has(id)) {
        throw new Error('Invalid file ID');
      }
      return this.openedFiles.get(id);
    };

    let processingWillPreventUnload = false;
    this.window.webContents.on('will-prevent-unload', () => {
      // Using showMessageBoxSync synchronously in the event handler causes broken focus on Windows.
      // See https://github.com/TurboWarp/desktop/issues/1245
      // To work around that, we won't cancel that will-prevent-unload event so the window stays
      // open. After a very short delay to let focus get fixed, we'll show a dialog and force close
      // the window ourselves if the user wants.

      // Due to the timeout, this event could theoretically fire multiple times before we show the
      // dialog. Make sure to only show one dialog if that happens.
      if (processingWillPreventUnload) {
        return;
      }
      processingWillPreventUnload = true;

      setTimeout(() => {
        const choice = dialog.showMessageBoxSync(this.window, {
          title: APP_NAME,
          type: 'info',
          buttons: [
            translate('unload.stay'),
            translate('unload.leave')
          ],
          cancelId: 0,
          defaultId: 0,
          message: translate('unload.message'),
          detail: translate('unload.detail'),
          noLink: true
        });
        if (choice === 1) {
          this.window.destroy();
        }
        processingWillPreventUnload = false;
      });
    });

    this.window.on('page-title-updated', (event, title, explicitSet) => {
      event.preventDefault();
      if (explicitSet && title) {
        this.window.setTitle(`${title} - ${APP_NAME}`);
        this.projectTitle = title;
      } else {
        this.window.setTitle(APP_NAME);
        this.projectTitle = '';
      }

      this.updateRichPresence();
    });
    this.window.setTitle(APP_NAME);

    this.window.on('focus', () => {
      this.updateRichPresence();
    });

    this.ipc.on('is-initially-fullscreen', (e) => {
      e.returnValue = isInitiallyFullscreen;
    });

    this.ipc.handle('get-initial-file', () => {
      return this.activeFileId;
    });

    this.ipc.handle('get-file', async (event, id) => {
      const file = getFileById(id);
      if (projectProcess.worker && file.type === TYPE_FILE && isSB3(file.path)) projectProcess.verify(file.lease);
      const {name, data} = await file.read();
      return {
        name,
        type: file.type,
        data
      };
    });

    this.ipc.on('set-locale', async (event, locale) => {
      if (typeof locale === 'string' && settings.locale !== locale) {
        settings.locale = locale;
        updateLocale(locale);

        // Imported late due to circular dependency
        const rebuildMenuBar = require('../menu-bar');
        rebuildMenuBar();

        // Let the save happen in the background, not important
        Promise.resolve().then(() => settings.save());
      }
      event.returnValue = {
        strings: getStrings()
      };
    });

    this.ipc.handle('set-changed', (event, changed) => {
      this.window.setDocumentEdited(changed);
    });

    this.ipc.handle('opened-file', (event, id) => {
      const file = getFileById(id);
      if (file.type !== TYPE_FILE) {
        throw new Error('Not a file');
      }
      this.activeFileId = id;
      this.openedProjectAt = Date.now();
      this.window.setRepresentedFilename(file.path);
    });

    let writing = false;
    this.ipc.handle('closed-file', async () => {
      if (projectProcess.worker && !writing) await projectProcess.detach();
      this.activeFileId = null;
      this.window.setRepresentedFilename('');
    });

    this.ipc.handle('drop-permissions', () => {
      SecurityPromptWindow.dropPermissions(this.window);
    });

    this.ipc.handle('show-open-file-picker', async () => {
      const result = await dialog.showOpenDialog(this.window, {
        properties: ['openFile'],
        defaultPath: settings.lastDirectory,
        filters: [
          {
            name: 'Scratch Project',
            extensions: ['sb3', 'sb2', 'sb'],
          }
        ]
      });
      if (result.canceled) {
        return null;
      }

      const filePath = result.filePaths[0];
      settings.lastDirectory = path.dirname(filePath);
      await settings.save();

      if (projectProcess.worker) {
        await projectProcess.open([filePath]);
        return null;
      }

      const id = generateFileId();
      this.openedFiles.set(id, new OpenedFile(TYPE_FILE, filePath));

      return {
        id,
        name: path.basename(filePath)
      };
    });

    this.ipc.handle('show-save-file-picker', async (event, suggestedName) => {
      const lastDirectory = path.join(settings.lastDirectory, '/');
      const joinedPath = path.join(lastDirectory, suggestedName);
      const safeJoinedPath = joinedPath.startsWith(lastDirectory) ? joinedPath : lastDirectory;

      const result = await dialog.showSaveDialog(this.window, {
        defaultPath: safeJoinedPath,
        filters: [
          {
            name: 'Scratch 3 Project',
            extensions: ['sb3'],
          }
        ]
      });
      if (result.canceled) {
        return null;
      }

      let filePath = result.filePath;

      let lease;
      if (projectProcess.worker) {
        try {
          lease = await projectProcess.reserve(filePath);
          filePath = lease.path;
        } catch (error) {
          dialog.showErrorBox(APP_NAME, error.message);
          return null;
        }
      }

      const unsafePath = getUnsafePaths().find(i => isChildPath(i.path, filePath));
      if (unsafePath) {
        if (lease) await projectProcess.cancel(lease);
        // No need to block until the message box is closed
        dialog.showMessageBox(this.window, {
          type: 'error',
          title: APP_NAME,
          message: translate('unsafe-path.title'),
          detail: translate(`unsafe-path.details`)
            .replace('{APP_NAME}', unsafePath.app)
            .replace('{file}', filePath),
          noLink: true
        });  
        return null;
      }

      settings.lastDirectory = path.dirname(filePath);
      try {
        await settings.save();
      } catch (error) {
        if (lease) await projectProcess.cancel(lease);
        throw error;
      }

      const id = generateFileId();
      const file = new OpenedFile(TYPE_FILE, filePath);
      file.lease = lease;
      this.openedFiles.set(id, file);

      return {
        id,
        name: path.basename(filePath)
      };
    });

    this.ipc.handle('get-preferred-media-devices', () => {
      return {
        microphone: settings.microphone,
        camera: settings.camera
      };
    });

    this.ipc.on('start-write-stream', async (startEvent, id) => {
      const file = getFileById(id);
      if (file.type !== TYPE_FILE) {
        throw new Error('Not a file');
      }

      const port = startEvent.ports[0];
      if (!port) return;
      if (projectProcess.worker && writing) {
        port.postMessage({error: new Error('Another project write is in progress.')});
        return;
      }

      /** @type {NodeJS.WritableStream|null} */
      let writeStream = null;
      let finishing = false;
      let failed = false;

      const handleError = (error) => {
        if (failed) return;
        failed = true;
        console.error('Write stream error', error);
        writing = false;
        if (file.lease) void projectProcess.cancel(file.lease).catch(console.error);
        if (error.code === denialCode && !this.window.isDestroyed()) {
          void dialog.showMessageBox(this.window, {
            type: 'warning', title: APP_NAME, message: error.message, noLink: true
          }).catch(console.error);
        }
        port.postMessage({
          error
        });

        // Make sure the port is started in case we encounter an error before we normally
        // begin to accept messages.
        port.start();
      };

      try {
        const verify = projectProcess.worker ? () => projectProcess.verify(file.lease) : undefined;
        const beforeReplace = plusRenderer ? verify : async () => {
          await assertStandardRendererCanOverwrite(file.path);
          verify?.();
        };
        verify?.();
        writing = true;
        if (!plusRenderer) await assertStandardRendererCanOverwrite(file.path);
        writeStream = await createAtomicWriteStream(file.path, beforeReplace);
      } catch (error) {
        handleError(error);
        return;
      }

      writeStream.on('atomic-error', handleError);
      port.once('close', () => {
        if (!finishing && !writeStream.destroyed) writeStream.emit('error', new Error('The renderer disconnected'));
      });

      const handleMessage = (data) => {
        if (finishing || failed) return;
        if (data.write) {
          if (writeStream.write(data.write)) {
            // Still more space in the buffer. Ask for more immediately.
            return;
          }
          // Wait for the buffer to become empty before asking for more.
          return new Promise(resolve => {
            writeStream.once('drain', resolve);
          });
        } else if (data.finish) {
          finishing = true;
          // Wait for the atomic file write to complete.
          return new Promise((resolve, reject) => {
            writeStream.once('atomic-finish', resolve);
            writeStream.once('atomic-error', reject);
            writeStream.end();
          }).then(async () => {
            if (file.lease) await projectProcess.commit(file.lease);
            writing = false;
          });
        } else if (data.abort) {
          writeStream.emit('error', new Error('Aborted by renderer process'));
          return;
        }
        throw new Error('Unknown message from renderer');
      };

      port.on('message', async (messageEvent) => {
        try {
          const data = messageEvent.data;
          const id = data.id;
          const result = await handleMessage(data);
          port.postMessage({
            response: {
              id,
              result
            }
          });
        } catch (error) {
          if (!finishing && !failed) writeStream.emit('error', error);
          else handleError(error);
        }
      });

      port.start();
    });

    this.ipc.on('alert', (event, message) => {
      event.returnValue = prompts.alert(this.window, message);
    });

    this.ipc.on('confirm', (event, message) => {
      event.returnValue = prompts.confirm(this.window, message);
    });

    this.ipc.handle('open-packager', () => {
      PackagerWindow.forEditor(this);
    });

    this.ipc.handle('open-new-window', () => {
      EditorWindow.newWindow();
    });

    this.ipc.handle('open-addon-settings', (event, search) => {
      AddonsWindow.show(search);
    });

    this.ipc.handle('open-desktop-settings', () => {
      DesktopSettingsWindow.show();
    });

    this.ipc.handle('open-privacy', () => {
      PrivacyWindow.show();
    });

    this.ipc.handle('open-about', () => {
      AboutWindow.show();
    });

    this.ipc.handle('get-advanced-customizations', async () => {
      const USERSCRIPT_PATH = path.join(app.getPath('userData'), 'userscript.js');
      const USERSTYLE_PATH = path.join(app.getPath('userData'), 'userstyle.css');

      const [userscript, userstyle] = await Promise.all([
        fsPromises.readFile(USERSCRIPT_PATH, 'utf-8').catch(() => ''),
        fsPromises.readFile(USERSTYLE_PATH, 'utf-8').catch(() => '')
      ]);

      return {
        userscript,
        userstyle
      };
    });

    this.ipc.handle('check-drag-and-drop-path', (event, filePath) => {
      FileAccessWindow.check(filePath);
    });

    this.ipc.on('project-process-mode', event => { event.returnValue = projectProcess.worker; });
    this.ipc.on('project-json-transfer-enabled', event => {
      event.returnValue = projectProcess.worker && projectJSONTransfer;
    });
    // The editor keeps the Dockview layout of each SB3 under this key, with or without project isolation.
    this.ipc.on('workspace-project-key', (event, id) => {
      try {
        const file = getFileById(id);
        event.returnValue = file.type === TYPE_FILE ? workspaceProjectKey(file.path) : null;
      } catch {
        event.returnValue = null;
      }
    });
    const yamlEnabled = projectProcess.worker && externalYaml;
    this.ipc.on('external-yaml-enabled', event => { event.returnValue = yamlEnabled; });
    const workspaceLayoutsEnabled = plusRenderer && yamlEnabled;
    this.ipc.on('workspace-layouts-enabled', event => { event.returnValue = workspaceLayoutsEnabled; });
    if (workspaceLayoutsEnabled) {
      this.ipc.handle('read-dockview-layout', (_event, key) => {
        if (!validDockviewKey(key)) throw new Error('Invalid workspace key.');
        return projectProcess.workspaceLayouts.read(key);
      });
      this.ipc.handle('read-dockview-layout-record', (_event, key) => {
        if (!validDockviewKey(key)) throw new Error('Invalid workspace key.');
        return projectProcess.workspaceLayouts.readRecord(key);
      });
      this.ipc.handle('write-dockview-layout', (_event, key, layout) => {
        if (!validDockviewKey(key)) throw new Error('Invalid workspace key.');
        if (!validDockviewLayout(layout)) return false;
        return projectProcess.workspaceLayouts.write(key, layout);
      });
    }
    if (yamlEnabled) {
      const yaml = new ExternalYamlFiles(projectProcess.yamlFiles);
      let selectingYaml = false;
      this.ipc.handle('open-external-yaml', async () => {
        if (selectingYaml) return null;
        selectingYaml = true;
        try {
          return await yaml.open(async () => {
            const result = await dialog.showOpenDialog(this.window, {
              properties: ['openFile'],
              defaultPath: settings.lastDirectory,
              filters: [{name: 'YAML', extensions: ['yaml', 'yml']}]
            });
            return result.canceled ? null : result.filePaths[0];
          });
        } finally {
          selectingYaml = false;
        }
      });
      this.ipc.handle('save-external-yaml', (event, id, revision, source) => yaml.save(id, revision, source));
      this.ipc.handle('close-external-yaml', (event, id) => yaml.close(id));
      this.window.webContents.on('did-navigate', () => {
        void yaml.closeAll().catch(error => console.error(error.message));
      });
    }
    installExternalEditor(this.ipc, this.window.webContents, {
      enabled: externalEditor,
      trusted: event => isTrustedEditorGitEvent(event, this.window.webContents),
      getSessions: externalEditorSessions
    });
    this.ipc.on('project-folder-rename-enabled', event => {
      event.returnValue = isTrustedEditorGitEvent(event, this.window.webContents);
    });
    const folderRename = createProjectFolderRename({
      locale: getLocale,
      dialogs: {
        chooseDirectory: async ({title, message, buttonLabel}) => {
          const result = await dialog.showOpenDialog(this.window, {title, message, buttonLabel, properties: ['openDirectory']});
          return result.canceled ? null : result.filePaths[0] ?? null;
        }
      }
    });
    this.ipc.handle('project-folder-rename', (event, currentName, newName) => {
      if (!isTrustedEditorGitEvent(event, this.window.webContents)) throw new Error('FORBIDDEN');
      return folderRename.rename(currentName, newName);
    });
    this.ipc.on('ai-agents-enabled', event => { event.returnValue = agentStore !== null; });
    installMergePlanMcp(this.ipc, this.window.webContents, mergePlanMcp ? async project => {
      const ja = getLocale()?.startsWith('ja');
      const {response} = await dialog.showMessageBox(this.window, {
        type: 'question', title: APP_NAME,
        message: ja ? 'この作品のマージ候補、テストの集計、試遊の停止位置・変数・リスト・ログをローカルMCPで共有しますか？' :
          'Share this project’s merge generations, test summaries, playtest stops, variables, lists and logs via local MCP?',
        detail: [project.repository, project.folder].filter(Boolean).join('/'),
        buttons: ja ? ['共有する', 'キャンセル'] : ['Share', 'Cancel'],
        defaultId: 1, cancelId: 1, noLink: true
      });
      return response === 0;
    } : null);
    if (agentStore) {
      const choose = async (title, properties, defaultPath) => {
        const result = await dialog.showOpenDialog(this.window, {title, properties, defaultPath});
        return result.canceled ? null : result.filePaths[0] ?? null;
      };
      const agents = createAiAgents({
        store: agentStore,
        spawn: require('node:child_process').spawn,
        locale: getLocale,
        dialogs: {
          chooseFile: title => choose(title, ['openFile'], process.platform === 'darwin' ? '/Applications' : undefined),
          chooseDirectory: title => choose(title, ['openDirectory']),
          confirm: async ({title, message, detail, allow, cancel}) => (await dialog.showMessageBox(this.window, {
            type: 'warning', title, message, detail, buttons: [allow, cancel], defaultId: 1, cancelId: 1, noLink: true
          })).response === 0
        }
      });
      this.ipc.handle('ai-agents-list', () => agents.list());
      this.ipc.handle('ai-agents-context', () => agents.context());
      this.ipc.handle('ai-agents-choose-context', (_event, kind) => agents.chooseContext(kind));
      this.ipc.handle('ai-agents-choose-app', () => agents.chooseApp());
      this.ipc.handle('ai-agents-save', (_event, revision, entries) => agents.save(revision, entries));
      this.ipc.handle('ai-agents-launch', (_event, id) => agents.launch(id));
    }
    const assetsEnabled = projectProcess.worker && projectAssetTransfer;
    this.ipc.on('project-asset-transfer-enabled', event => { event.returnValue = assetsEnabled; });
    if (assetsEnabled) {
      let pending = false;
      const oneAssetOperation = handler => async (event, ...args) => {
        if (pending) throw new Error('A project asset transfer is already running.');
        pending = true;
        try {
          return await handler(...args);
        } finally {
          pending = false;
        }
      };
      this.ipc.handle('stage-transfer-asset', oneAssetOperation(projectProcess.stageTransferAsset));
      this.ipc.handle('read-transfer-asset', oneAssetOperation(async (transferId, asset) =>
        new Uint8Array(await projectProcess.readTransferAsset(transferId, asset))));
      this.ipc.handle('discard-transfer-asset', oneAssetOperation(projectProcess.discardTransferAsset));
    }
    this.ipc.handle('open-dropped-projects', (event, files) => {
      if (projectProcess.worker && Array.isArray(files) && files.length &&
          files.every(file => typeof file === 'string' && /\.(sb3|sb2|sb)$/i.test(file) && path.isAbsolute(file))) {
        return projectProcess.open(files);
      }
    });

    /**
     * Refers to the full screen button in the editor, not the OS-level fullscreen through
     * F11/Alt+Enter (Windows, Linux) or buttons provided by the OS (macOS).
     */
    this.isInEditorFullScreen = false;

    this.ipc.handle('set-is-full-screen', (event, isFullScreen) => {
      this.isInEditorFullScreen = !!isFullScreen;
    });

    const editorURL = new URL(`tw-editor://./${rendererDirectory}/gui.html`);
    installGitHubExtensionSourceJobs(this.ipc, this.window.webContents, {builder: sourceBuilder, enabled: githubExtensionSourceBuild});
    if (plusRenderer) {
      this.window.webContents.on('did-create-window', (window, details) => {
        if (!isTestRunWindow(details)) return;
        window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
        window.webContents.on('will-navigate', event => event.preventDefault());
      });
      installLocalExtensionDevelopment(this.ipc, this.window.webContents, {
        sourceBuilder,
        sourceEditor: localExtensionSourceNavigation ? createVSCodeSourceEditor({userDirectory: app.getPath('home')}) : undefined,
        chooseDirectory: async () => {
          const ja = settings.locale?.startsWith('ja');
          const result = await dialog.showOpenDialog(this.window, {
            title: ja ? '拡張ブロックの開発フォルダを選択' : 'Choose an extension development folder',
            properties: ['openDirectory']
          });
          return result.canceled ? null : result.filePaths[0];
        },
        confirm: async (directory, id, mode) => {
          const ja = settings.locale?.startsWith('ja');
          const result = await dialog.showMessageBox(this.window, {
            type: 'question',
            message: ja ? '開発中の拡張ブロックを自動で更新しますか？' : 'Reload development builds automatically?',
            detail: mode === 'source' ? (ja ?
              'Desktop がこのフォルダの標準 TypeScript プロジェクトを隔離環境でビルドし、拡張ブロック ' + id + ' を作品のサンドボックスに読み込みます。ソースを保存すると自動で反映されます。\n\n' + directory :
              'Desktop builds this folder’s standard TypeScript project in isolation and loads extension ' + id + ' into the project sandbox. Saving source changes updates it automatically.\n\n' + directory) :
              ja ? `拡張ブロック ${id} をサンドボックスで実行します。次のフォルダで完成した互換ビルドが、この作品に自動で反映されます。\n\n${directory}` :
              `Extension ${id} runs in the sandbox. Compatible builds completed in this folder will update this project automatically.\n\n${directory}`,
            buttons: ja ? ['キャンセル', '監視を開始'] : ['Cancel', 'Start Watching'],
            defaultId: 0, cancelId: 0, noLink: true
          });
          return result.response === 1;
        }
      });
      const {installLocalEditorAddonDevelopment} = require('../local-editor-addon-development');
      installLocalEditorAddonDevelopment(this.ipc, this.window.webContents, {
        chooseDirectory: async () => {
          const ja = settings.locale?.startsWith('ja');
          const result = await dialog.showOpenDialog(this.window, {
            title: ja ? 'エディタアドオンの開発フォルダを選択' : 'Choose an editor add-on development folder',
            properties: ['openDirectory']
          });
          return result.canceled ? null : result.filePaths[0];
        },
        confirm: async (directory, id, {scripts, activation, paintClipboard, viewport}) => {
          const ja = settings.locale?.startsWith('ja');
          const detail = scripts ?
            (ja ? `エディタアドオン ${id} の JavaScript を隔離環境で実行します。` :
              `JavaScript for ${id} runs in an isolated environment.`) :
            (ja ? `エディタアドオン ${id} を有効にします。` : `This enables the editor add-on ${id}.`);
          const timing = activation === 'startup' ?
            (ja ? 'このフォルダの新しいビルドはエディターの再読み込み時に反映します。' :
              'New builds from this folder are applied when the editor reloads.') :
            (ja ? 'このフォルダの新しいビルドを自動で反映します。' :
              'New builds from this folder are applied automatically.');
          const paint = paintClipboard ? (ja ? 'コスチュームエディターの貼り付け位置を元の位置に戻す操作を許可します。' :
            'Allows resetting the costume editor paste offset.') : '';
          const blocks = viewport ? (ja ? 'ブロックのワークスペースの表示位置と拡大率を操作できます。' :
            'Allows changing the position and zoom of the blocks workspace.') : '';
          const result = await dialog.showMessageBox(this.window, {
            type: 'question',
            message: ja ? 'エディタアドオンを有効にしますか？' : 'Enable this editor add-on?',
            detail: [detail, timing, paint, blocks, `\n${directory}`].filter(Boolean).join('\n'),
            buttons: ja ? ['キャンセル', '監視を開始'] : ['Cancel', 'Start Watching'],
            defaultId: 0, cancelId: 0, noLink: true
          });
          return result.response === 1;
        }
      });
    } else {
      this.ipc.on('local-extension-development-enabled', event => { event.returnValue = false; });
      this.ipc.on('local-editor-addon-enabled', event => { event.returnValue = false; });
    }
    if (gitEnabled) {
      installEditorGit(this.ipc, this.window.webContents, {
        clientId: gitClientId, store: gitStore, githubApi: gitGitHubApi, promptPersonalToken: gitTokenPrompt,
        gitCredentialHelper: credentialHelper,
        publication: publishContract && {
          capabilities: publishCapabilities, contract: publishContract, journal: publishJournal,
          confirm: async (intent, login, signal) => {
            const ja = settings.locale?.startsWith('ja');
            const labels = ja ? {
              pr: 'PR の作成', merge: 'PR の作成とマージ', noChecks: 'CI チェックがない場合のマージを許可',
              link: '関連 Issue', create: '新規 Issue', close: 'マージ後に Issue をクローズ',
              stack: '親 PR', stackBase: 'スタックの反映先',
              stackMerge: '親と下位の PR がマージされた後、差分が一致し、新しい CI が通った場合にこの PR をマージ'
            } : {
              pr: 'Create pull request', merge: 'Create and merge pull request', noChecks: 'Allow merge without check runs',
              link: 'Linked issue', create: 'New issue', close: 'Close issue after merge',
              stack: 'Parent PR', stackBase: 'Stack target branch',
              stackMerge: 'Merge this PR after all lower PRs have merged, the diff matches and fresh CI passes'
            };
            const {issue, stackParent} = intent;
            const {response, checkboxChecked} = await dialog.showMessageBox(this.window, {
              type: 'question', title: APP_NAME,
              message: labels[intent.goal],
              checkboxChecked: false,
              checkboxLabel: ja ? 'この公開の記録を暗号化して端末に保存する' :
                'Save an encrypted record of this publication on this device',
              detail: [
                login + ' → ' + intent.remote,
                intent.head + ' (' + intent.commitOid + ') → ' + intent.base + ' (' + intent.baseOid + ')',
                stackParent ? labels.stack + ' #' + stackParent.number + '\n' + labels.stackBase + ' ' + stackParent.targetBase : '',
                stackParent && intent.goal === 'merge' ? labels.stackMerge : '',
                ja ? '既定はメモリーのみです。アプリ終了後も再開する場合だけ保存を選んでください。保存時は OS の鍵（Mac ではキーチェーン）を使い、アカウント名・公開内容・進捗を暗号化します。' :
                  'By default progress is lost when you quit. Select storage only to resume after quitting. Your OS key store (Keychain on Mac) protects your account name, publication details and progress.',
                intent.title, intent.body,
                intent.allowNoChecks ? labels.noChecks : '',
                issue ? ('number' in issue ? labels.link + ' #' + issue.number : labels.create + '\n' + issue.title + '\n' + issue.body) : '',
                issue?.closeAfterMerge ? labels.close : ''
              ].filter(Boolean).join('\n\n'),
              buttons: ja ? ['キャンセル', '承認'] : ['Cancel', 'Approve'], cancelId: 0, defaultId: 0, noLink: true, signal
            });
            if (response !== 1) return false;
            return checkboxChecked ? 'encrypted' : true;
          },
          confirmRestore: async (remote, login, signal) => {
            const ja = settings.locale?.startsWith('ja');
            const {response} = await dialog.showMessageBox(this.window, {
              type: 'question', title: APP_NAME,
              message: ja ? '以前の公開記録を復元しますか？' : 'Restore the saved publication?',
              detail: login + ' → ' + remote + '\n\n' + (ja ?
                '復元すると OS の鍵（Mac ではキーチェーン）を使って公開内容を読み、以後の進捗も暗号化して保存します。キャンセルすると送信せずに停止します。' :
                'Restore uses your OS key store (Keychain on Mac) to read the record and keep saving encrypted progress. Cancel to stop without sending.'),
              buttons: ja ? ['キャンセル', '復元'] : ['Cancel', 'Restore'], cancelId: 0, defaultId: 0, noLink: true, signal
            });
            return response === 1;
          }
        },
        confirmPairRepository: async ({account, repository, write, review}, signal) => {
          const ja = settings.locale?.startsWith('ja');
          const operations = [write && (ja ? 'プッシュ' : 'Push'), review && (ja ? 'レビュー送信' : 'Submit reviews')].filter(Boolean);
          const {response} = await dialog.showMessageBox(this.window, {
            type: 'question', title: APP_NAME,
            message: ja ? 'このアカウントでGitHubの操作を許可しますか？' : 'Allow GitHub operations as this account?',
            detail: `@${account.login} (GitHub ID ${account.id})\ngithub.com/${repository.owner}/${repository.repo} (ID ${repository.id})\n${operations.join(' / ')}`,
            buttons: ja ? ['キャンセル', '許可'] : ['Cancel', 'Allow'], cancelId: 0, defaultId: 0, noLink: true, signal
          });
          return response === 1;
        },
        confirmGitCredential: async ({owner, repo}, login, signal) => {
          const {response} = await dialog.showMessageBox(this.window, {
            type: 'question', title: APP_NAME,
            message: 'Use saved GitHub credentials?',
            detail: 'Account: ' + login + '\nRepository: github.com/' + owner + '/' + repo,
            buttons: ['Cancel', 'Use Git credentials'], cancelId: 0, defaultId: 0, noLink: true, signal
          });
          return response === 1;
        }
      });
    } else {
      this.ipc.on('local-git-enabled', event => { event.returnValue = false; });
      this.ipc.on('local-git-auth-enabled', event => { event.returnValue = false; });
      this.ipc.on('local-git-publication-enabled', event => { event.returnValue = false; });
      this.ipc.on('local-git-author-enabled', event => { event.returnValue = false; });
      this.ipc.on('pair-git-enabled', event => { event.returnValue = false; });
    }
    installRepositoryCreation(this.ipc, this.window.webContents, creationContract && {
      clientId: creationClientId, contract: creationContract, journal: creationJournal,
      confirmCreate: async ({owner, name, visibility, description, account}, signal) => {
        const ja = settings.locale?.startsWith('ja');
        const visibilityLabel = visibility === 'private' ? (ja ? '非公開' : 'Private') : (ja ? '公開' : 'Public');
        const {response} = await dialog.showMessageBox(this.window, {
          type: 'question', title: APP_NAME,
          message: ja ? 'GitHub リポジトリを作成しますか？' : 'Create this GitHub repository?',
          detail: `${account} → github.com/${owner}/${name}\n${visibilityLabel}\n${description}`,
          buttons: ja ? ['キャンセル', '作成'] : ['Cancel', 'Create'], cancelId: 0, defaultId: 0, noLink: true, signal
        });
        return response === 1;
      },
      confirmAdoption: async ({owner, name, id, account}, signal) => {
        const ja = settings.locale?.startsWith('ja');
        const {response} = await dialog.showMessageBox(this.window, {
          type: 'question', title: APP_NAME,
          message: ja ? 'この空の GitHub リポジトリで作成を再開しますか？' : 'Continue with this empty GitHub repository?',
          detail: `${account} → github.com/${owner}/${name} (ID ${id})`,
          buttons: ja ? ['キャンセル', '再開'] : ['Cancel', 'Continue'], cancelId: 0, defaultId: 0, noLink: true, signal
        });
        return response === 1;
      }
    });
    this.ipc.on('editor-popouts-enabled', event => { event.returnValue = editorPopouts.size > 0; });
    if (editorPopouts.size) {
      this.handleEditorPopout = installEditorPopouts(this, editorURL, editorPopouts);
    }
    this.loadURL(editorURL.href);
    this.show();
  }

  getPreload () {
    return 'editor';
  }

  getDimensions () {
    return {
      width: 1280,
      height: 800
    };
  }

  getBackgroundColor () {
    return '#333333';
  }

  applySettings () {
    this.window.webContents.setBackgroundThrottling(settings.backgroundThrottling);
  }

  enumerateMediaDevices () {
    // Used by desktop settings
    return new Promise((resolve, reject) => {
      this.ipc.once('enumerated-media-devices', (event, result) => {
        if (typeof result.error !== 'undefined') {
          reject(result.error);
        } else {
          resolve(result.devices);
        }
      });
      this.window.webContents.send('enumerate-media-devices');
    });
  }

  handleWindowOpen (details) {
    if (plusRenderer && isTestRunWindow(details) &&
        this.window.webContents.getURL().split(/[?#]/u, 1)[0] === 'tw-editor://./plus-gui/gui.html') {
      return {action: 'allow', outlivesOpener: false};
    }
    if (isReservedPopout(details.frameName)) {
      return this.handleEditorPopout?.(details) ?? {action: 'deny'};
    }

    const url = new URL(details.url);
    const params = new URLSearchParams(url.search);

    // Open extension sample projects in-app
    if (
      url.protocol === 'tw-editor:' &&
      url.host === '.' &&
      params.has('project_url')
    ) {
      const projectUrl = params.get('project_url');
      const parsedFile = parseOpenedFile(projectUrl, null);
      if (parsedFile.type === TYPE_SAMPLE) {
        if (projectProcess.worker) void projectProcess.open([projectUrl]);
        else new EditorWindow(parsedFile, null);
        return {
          action: 'deny'
        };
      }
    }

    // Open extension documentation in-app
    const extensionsDocsMatch = details.url.match(
      /^https:\/\/extensions\.turbowarp\.org\/([\w_\-.\/]+)$/
    );
    if (extensionsDocsMatch) {
      ExtensionDocumentationWindow.open(extensionsDocsMatch[1]);
      return {
        action: 'deny'
      };
    }

    return super.handleWindowOpen(details);
  }

  canExitFullscreenByPressingEscape () {
    return !this.isInEditorFullScreen;
  }

  updateRichPresence () {
    RichPresence.setActivity(this.projectTitle, this.openedProjectAt);
  }

  /**
   * @param {string[]} files
   * @param {boolean} fullscreen
   * @param {string|null} workingDirectory
   */
  static openFiles (files, fullscreen, workingDirectory) {
    if (files.length === 0) {
      EditorWindow.newWindow(fullscreen);
    } else {
      for (const file of files) {
        new EditorWindow(parseOpenedFile(file, workingDirectory), fullscreen);
      }
    }
  }

  /**
   * Open a new window with the default project.
   * @param {boolean} fullscreen
   */
  static newWindow (fullscreen) {
    if (projectProcess.worker) return void projectProcess.open([]);
    new EditorWindow(null, fullscreen);
  }

  static openIsolatedProject (file, fullscreen) {
    return new EditorWindow(file ? parseOpenedFile(file, process.cwd()) : null, fullscreen);
  }
}

module.exports = EditorWindow;
