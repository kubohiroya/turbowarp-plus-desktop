const maxSourceBytes = 4 * 1024 * 1024;

const createDocumentSessions = async () => {
  // The package is ESM. It keeps the working copies and a private VS Code profile in the system temporary directory.
  const {createDocumentEditorSessions} =
    await import('@kubohiroya/turbowarp-plus-editor-document-editor/sessions');
  return createDocumentEditorSessions();
};

/** One set of working copies per application process, created when a document is first opened. */
function createExternalEditorStore (createSessions = createDocumentSessions) {
  let sessions = null;
  return () => {
    if (!sessions) {
      const starting = createSessions();
      sessions = starting;
      starting.catch(() => { if (sessions === starting) sessions = null; });
    }
    return sessions;
  };
}

/**
 * Lets the document editor of one window open its documents in VS Code. The renderer supplies document text and
 * session IDs only: it never sees a path and cannot choose the application, its arguments or a file to open.
 */
function installExternalEditor (ipc, webContents, {enabled, trusted, getSessions}) {
  ipc.on('external-editor-enabled', event => { event.returnValue = enabled && trusted(event); });
  if (!enabled) return;

  const owned = new Set();
  let generation = 0;
  const release = () => {
    generation++;
    const ids = [...owned];
    owned.clear();
    if (!ids.length) return;
    // Closing a session keeps its working file on disk.
    void getSessions().then(sessions => Promise.allSettled(ids.map(id => sessions.close(id)))).catch(() => {});
  };
  // did-navigate covers document loads only, so changing the hash or the history keeps the sessions.
  webContents.on('did-navigate', release);
  webContents.once('destroyed', release);

  // Electron drops the fields of a rejected error, so failures are returned as values.
  const handle = (channel, operation) => ipc.handle(channel, async (event, argument) => {
    try {
      if (!trusted(event)) throw Object.assign(new Error('FORBIDDEN'), {status: 403});
      return {value: await operation(argument)};
    } catch (error) {
      if (!error?.status) console.error('External editor failed:', error);
      return {error: error?.status ? error.message : 'The external editor could not be used.'};
    }
  });
  const session = operation => async id => {
    if (!owned.has(id)) {
      throw Object.assign(new Error('The YAML session is no longer active.'), {status: 404});
    }
    return operation(await getSessions(), id);
  };

  handle('external-editor-config', () => ({available: true, editor: 'VSCode', maxSourceBytes}));
  handle('external-editor-open', async input => {
    const started = generation;
    const sessions = await getSessions();
    const opened = await sessions.open(input);
    if (started !== generation) {
      await sessions.close(opened.id);
      throw Object.assign(new Error('The project was closed.'), {status: 409});
    }
    owned.add(opened.id);
    return opened;
  });
  handle('external-editor-reopen', session((sessions, id) => sessions.reopen(id)));
  handle('external-editor-read', session((sessions, id) => sessions.read(id)));
  handle('external-editor-close', session((sessions, id) => {
    owned.delete(id);
    return sessions.close(id);
  }));
}

module.exports = {createExternalEditorStore, installExternalEditor};
