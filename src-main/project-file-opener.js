const fs = require('node:fs/promises');
const path = require('node:path');

/**
 * Opens a file of the project folder in the default app of the operating system.
 *
 * The renderer opens folders through File System Access handles and never sees a path, so it names a file by its
 * place inside the folder. The folders are the ones Electron reports when it checks the renderer's access to them,
 * which the user has picked or dropped. A file opens only when it is in such a folder and has the size and the time
 * of the one the renderer read.
 */

// Files that are looked at or edited. Anything that runs, installs or mounts when opened stays out, and so do names
// without an extension.
const extensions = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'avif', 'ico', 'svg',
  'wav', 'mp3', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'aif', 'aiff',
  'mp4', 'm4v', 'mov', 'ogv', 'webm',
  'txt', 'md', 'markdown', 'json', 'yaml', 'yml', 'csv', 'tsv', 'css', 'pdf'
]);
const maxFolders = 32;

const insideFolder = relative => typeof relative === 'string' && relative.length <= 4096 &&
  // eslint-disable-next-line no-control-regex
  !/[\\\u0000-\u001f]/u.test(relative) && relative.split('/').every(part => part && part !== '.' && part !== '..');

/** `openPath` is Electron's `shell.openPath`: it resolves to '' or to a message when nothing opened. */
function createProjectFileOpener ({openPath}) {
  // The folder checked last comes last.
  const folders = new Set();
  let opening = false;

  const find = async ({path: relative, size, lastModified}) => {
    for (const folder of [...folders].reverse()) {
      try {
        const root = await fs.realpath(folder);
        const file = await fs.realpath(path.join(root, ...relative.split('/')));
        if (!file.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) continue;
        const stat = await fs.stat(file);
        // The renderer's time has whole milliseconds.
        if (stat.isFile() && stat.size === size && Math.abs(stat.mtimeMs - lastModified) < 2) return file;
      } catch {
        // Not in this folder.
      }
    }
    return null;
  };

  return {
    /** Remembers a folder the renderer has been given access to. */
    addFolder (folder) {
      if (typeof folder !== 'string' || !path.isAbsolute(folder)) return;
      folders.delete(folder);
      folders.add(folder);
      if (folders.size > maxFolders) folders.delete(folders.values().next().value);
    },
    /** Resolves to whether the file was handed to an app. */
    async open (request) {
      if (opening || !insideFolder(request?.path) || !Number.isFinite(request.size) || !Number.isFinite(request.lastModified)) {
        return false;
      }
      opening = true;
      try {
        const file = await find(request);
        // Judged by the file itself: a link may carry another name.
        if (!file || !extensions.has(path.extname(file).slice(1).toLowerCase())) return false;
        return await openPath(file) === '';
      } finally {
        opening = false;
      }
    }
  };
}

module.exports = {createProjectFileOpener};
