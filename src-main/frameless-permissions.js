// Some Electron permission requests and checks are not tied to a web contents, so we can't delegate
// permission checks to the AbstractWindow instance. Those requests get handled here.

const {shell} = require('electron');
const {createProjectFileOpener} = require('./project-file-opener');

// Checks of folder access are not tied to a web contents either, and they are the only ones that name the folder.
const projectFiles = createProjectFileOpener({openPath: file => shell.openPath(file)});

const PROJECT_RUNNING_ORIGINS = [
  'tw-editor://./'
];

/**
 * @param {string} permission
 * @param {string} requestingOrigin
 * @param {Electron.PermissionRequest} details
 * @returns {boolean}
 */
const check = (permission, requestingOrigin, details) => {
  const allowed = PROJECT_RUNNING_ORIGINS.includes(requestingOrigin) && permission === 'fileSystem';
  if (allowed && details.isDirectory) projectFiles.addFolder(details.filePath);
  return allowed;
};

/**
 * @param {string} permission
 * @param {Electron.PermissionRequest} details 
 * @returns {boolean}
 */
const request = (permission, details) => {
  return false;
};

module.exports = {
  projectFiles,
  check,
  request
};
