import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync, realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import payloadTools from '../src-main/standard-extension-payload.js';
import cacheTools from '../src-main/standard-extension-tool-cache.js';

const desktop = path.resolve(import.meta.dirname, '..');
const toolchain = '@kubohiroya/sb3-toolchain';
const manifest = '@kubohiroya/turbowarp-extension-manifest';

function packageDirectory (name, from) {
  const resolve = createRequire(path.join(from, 'package.json')).resolve;
  const location = resolve.paths(name).map(dir => path.join(dir, name))
    .find(dir => existsSync(path.join(dir, 'package.json')));
  if (!location) throw new Error('Missing installed compiler package ' + name);
  return realpathSync(location);
}

async function prepare (platform, arch) {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['arm64', 'x64'].includes(arch) ||
      (platform !== 'darwin' && arch !== 'x64')) throw new Error('Unsupported compiler target');
  const target = path.join(desktop, 'dist-standard-extension-compiler', arch);
  const root = packageDirectory(toolchain, desktop);
  const packageJSON = async dir => JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
  const config = await packageJSON(root);
  const desktopConfig = await packageJSON(desktop);
  const dependencyLock = JSON.parse(await readFile(path.join(desktop, 'package-lock.json'), 'utf8'));
  const packages = {};
  const record = (name, version) => {
    const entries = Object.entries(dependencyLock.packages).filter(([file, entry]) =>
      file.endsWith('node_modules/' + name) && entry.version === version).map(([, entry]) => entry);
    const integrities = new Set(entries.map(entry => entry.integrity));
    if (integrities.size !== 1 || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(entries[0]?.integrity)) throw new Error('Missing pinned compiler integrity for ' + name);
    packages[name] = {version, integrity: entries[0].integrity};
  };
  if (config.version !== desktopConfig.devDependencies[toolchain]) throw new Error('Compiler pin differs from the install');

  await rm(target, {recursive: true, force: true});
  const modules = path.join(target, 'node_modules');
  const installed = new Map();
  const install = async (name, source, requiredVersion) => {
    const directory = packageDirectory(name, source);
    const pkg = await packageJSON(directory);
    if ((requiredVersion && pkg.version !== requiredVersion) || (installed.has(name) && installed.get(name) !== pkg.version)) {
      throw new Error('Unexpected compiler dependency version for ' + name);
    }
    if (installed.has(name)) return;
    installed.set(name, pkg.version);
    record(name, pkg.version);
    await mkdir(path.dirname(path.join(modules, name)), {recursive: true});
    await cp(directory, path.join(modules, name), {
      recursive: true, filter: file => file === directory || !path.relative(directory, file).split(path.sep).includes('node_modules')
    });
    for (const dependency of Object.keys(pkg.dependencies ?? {})) await install(dependency, directory);
  };
  try {
    const localToolchain = path.join(modules, toolchain);
    await mkdir(path.join(localToolchain, 'dist'), {recursive: true});
    record(toolchain, config.version);
    for (const file of ['package.json', 'LICENSE', 'dist']) await cp(path.join(root, file), path.join(localToolchain, file), {recursive: true});
    await install(manifest, root, config.dependencies[manifest]);
    if (config.dependencies['@noble/hashes']) await install('@noble/hashes', root, config.dependencies['@noble/hashes']);
    await install('rolldown', root, config.dependencies.rolldown);
    const binding = platform === 'darwin' ? `darwin-${arch}` : platform === 'linux' ? `linux-${arch}-gnu` : `win32-${arch}-msvc`;
    await install('@rolldown/binding-' + binding, packageDirectory('rolldown', root), config.dependencies.rolldown);
    await cp(path.join(desktop, 'src-main/standard-extension-worker.mjs'), path.join(target, 'worker.mjs'));
    if (platform === 'win32') {
      // Stop Node's package-scope lookup inside the fixed compiler closure.
      // Do not grant reads to host ancestors or import any project package metadata.
      await writeFile(path.join(target, 'package.json'), JSON.stringify({
        name: 'turbowarp-standard-compiler-runtime', private: true, type: 'module'
      }) + '\n');
    }
    const observed = payloadTools.inspectPayload(target);
    await writeFile(path.join(target, 'compiler-lock.json'), JSON.stringify({
      formatVersion: 1, recipe: 'turbowarp-standard-worker-v1', platform, arch,
      electronVersion: dependencyLock.packages['node_modules/electron'].version, packages, ...observed
    }) + '\n');
    await prepareDistribution(target);
  } catch (error) {
    await rm(target, {recursive: true, force: true});
    throw error;
  }
}

export async function prepareDistribution (payload) {
  const lock = JSON.parse(await readFile(path.join(payload, 'compiler-lock.json'), 'utf8'));
  payloadTools.verifyPayload(payload, lock.arch, lock.platform);
  const target = path.join(desktop, 'dist-standard-extension-tools', lock.arch);
  const assets = path.join(desktop, 'dist-standard-extension-tool-assets');
  await rm(target, {recursive: true, force: true});
  await mkdir(target, {recursive: true});
  await mkdir(assets, {recursive: true});
  const temporary = path.join(assets, `compiler-${lock.platform}-${lock.arch}.tmp`);
  await rm(temporary, {force: true});
  const download = await cacheTools.writeToolArchive(payload, temporary);
  const filename = `compiler-${lock.platform}-${lock.arch}-${download.sha256}.twcompiler.gz`;
  await cp(temporary, path.join(assets, filename));
  await rm(temporary);
  download.url = `https://github.com/kubohiroya/turbowarp-plus-desktop/releases/download/toolchains-v1/${filename}`;
  const descriptor = cacheTools.validateDescriptor({formatVersion: 1, lock, download}, lock.platform, lock.arch);
  await writeFile(path.join(target, 'descriptor.json'), JSON.stringify(descriptor) + '\n');
  const cacheLock = path.join(target, lock.platform === 'win32' ? 'source-cache-lock.exe' : 'source-cache-lock');
  const cacheSource = path.join(desktop, 'build/source-cache-lock.c');
  if (lock.platform === 'win32' && process.platform === 'win32') {
    execFileSync('cl.exe', ['/nologo', '/O2', '/MT', cacheSource, '/Fe:' + cacheLock,
      '/Fo:' + path.join(target, 'source-cache-lock.obj')], {stdio: 'inherit'});
  } else if (lock.platform === 'win32') {
    throw new Error('Build the Windows compiler resources on Windows with MSVC');
  } else {
    execFileSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', '-Werror',
      ...(lock.platform === 'darwin' ? ['-arch', lock.arch === 'x64' ? 'x86_64' : 'arm64'] : []), cacheSource, '-o', cacheLock], {stdio: 'inherit'});
  }
  await rm(path.join(target, 'source-cache-lock.obj'), {force: true});
  const cacheHash = createHash('sha256').update(await readFile(cacheLock)).digest('hex');
  await writeFile(path.join(target, 'cache-lock.json'), JSON.stringify({formatVersion: 1,
    file: path.basename(cacheLock), sha256: cacheHash}) + '\n');
  {
    const windows = lock.platform === 'win32';
    const helper = path.join(target, windows ? 'source-sandbox.exe' : 'source-sandbox');
    const source = path.join(desktop, 'build', windows ? 'source-sandbox-windows.cpp' :
      lock.platform === 'darwin' ? 'source-sandbox-macos.c' : 'source-sandbox-linux.c');
    if (windows && process.platform === 'win32') {
      execFileSync('cl.exe', ['/nologo', '/std:c++17', '/EHsc', '/O2', '/MT', source, '/Fe:' + helper,
        '/Fo:' + path.join(target, 'source-sandbox.obj'), '/link', 'userenv.lib', 'advapi32.lib', 'ole32.lib', 'shell32.lib', 'uuid.lib'], {stdio: 'inherit'});
    } else if (windows) {
      throw new Error('Build the Windows sandbox on Windows with MSVC');
    } else if (lock.platform === 'darwin') {
      execFileSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', '-Werror',
        '-arch', lock.arch === 'x64' ? 'x86_64' : 'arm64', source, '-o', helper], {stdio: 'inherit'});
    } else {
      if (process.platform !== 'linux' || process.arch !== lock.arch) throw new Error('Build the Linux sandbox on its native target');
      execFileSync('cc', ['-std=gnu11', '-O2', '-Wall', '-Wextra', '-Werror', source, '-o', helper], {stdio: 'inherit'});
    }
    await writeFile(path.join(target, 'sandbox-lock.json'), JSON.stringify({formatVersion: 1,
      file: path.basename(helper), sha256: createHash('sha256').update(await readFile(helper)).digest('hex')}) + '\n');
    await rm(path.join(target, 'source-sandbox.obj'), {force: true});
  }
  return {descriptor, filename};
}

export default async function beforePack ({electronPlatformName, arch, targets}) {
  if (targets.some(target => target.name === 'mas' || target.name === 'mas-dev')) return;
  const {Arch} = await import('electron-builder');
  await prepare(electronPlatformName, Arch[arch]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--package-payload' && process.argv.length === 4) await prepareDistribution(path.resolve(process.argv[3]));
  else if (process.argv.length === 2) await prepare(process.platform, process.arch);
  else throw new Error('Usage: prepare-standard-extension-compiler.mjs [--package-payload <trusted prepared payload>]');
}
