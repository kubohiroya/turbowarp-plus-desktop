const {execFile} = require('node:child_process');
const {accessSync, constants, statSync} = require('node:fs');
const {homedir} = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');

const unavailable = () => Object.assign(new Error('LOCAL_EXTENSION_UNAVAILABLE'), {code: 'LOCAL_EXTENSION_UNAVAILABLE'});
const coordinate = value => Number.isSafeInteger(value) && value > 0 && value <= 9999999;
const executableFile = file => {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
};

function createVSCodeSourceEditor ({platform = process.platform, userDirectory = homedir(), environment = process.env,
  isExecutable = executableFile, execute = promisify(execFile)} = {}) {
  const paths = platform === 'win32' ? path.win32 : path;
  const candidates = platform === 'darwin' ? [
    '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    paths.join(userDirectory, 'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code')
  ] : platform === 'linux' ? ['/usr/bin/code', '/usr/local/bin/code', '/usr/share/code/bin/code', '/snap/bin/code'] :
    platform === 'win32' ? [
      paths.join(environment.LOCALAPPDATA || paths.join(userDirectory, 'AppData', 'Local'), 'Programs', 'Microsoft VS Code', 'Code.exe'),
      paths.join(environment.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe')
    ] : [];
  const command = candidates.find(file => paths.isAbsolute(file) && isExecutable(file));
  if (!command) return undefined;
  return async ({file, line, column}) => {
    if (typeof file !== 'string' || !paths.isAbsolute(file) || file.includes('\0') ||
        !coordinate(line) || !coordinate(column)) throw unavailable();
    try {
      // The app and options are fixed; a diagnostic cannot supply a command, URI or extra arguments.
      await execute(command, ['--reuse-window', '--goto', `${file}:${line}:${column}`],
        {shell: false, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024});
    } catch {
      throw unavailable();
    }
  };
}

module.exports = {createVSCodeSourceEditor};
