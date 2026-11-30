import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstat, mkdir, readFile, realpath, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';

// Install only the pinned native acceptance dependencies, without the Editor or GUI Git dependencies.
const root = path.resolve(import.meta.dirname, '..');
const full = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
const selected = new Map();
const resolve = (name, from = '') => {
  for (;;) {
    const key = (from ? from + '/' : '') + 'node_modules/' + name;
    if (full.packages[key]) return key;
    if (!from) throw new Error('Missing pinned native dependency: ' + name);
    const parent = from.lastIndexOf('/node_modules/');
    from = parent < 0 ? '' : from.slice(0, parent);
  }
};
const include = key => {
  if (selected.has(key)) return;
  const entry = full.packages[key];
  assert.ok(entry.version && entry.integrity && /^https:\/\/registry\.npmjs\.org\//u.test(entry.resolved),
    'Native acceptance only installs pinned registry archives');
  selected.set(key, entry);
  const optional = {...entry.optionalDependencies};
  for (const [name, metadata] of Object.entries(entry.peerDependenciesMeta ?? {})) if (metadata.optional) optional[name] = true;
  for (const name of Object.keys({...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies})) {
    let dependency;
    try { dependency = resolve(name, key); } catch (error) { if (Object.hasOwn(optional, name)) continue; throw error; }
    include(dependency);
  }
};
const devDependencies = {};
for (const name of ['@kubohiroya/sb3-toolchain', 'electron', '@electron/fuses', '@electron/asar', '@babel/core', '@babel/preset-env',
  '@babel/preset-react', 'react', 'react-dom', 'webpack', 'babel-loader']) {
  const key = resolve(name); include(key); devDependencies[name] = full.packages[key].version;
}
const directory = path.join(root, 'dist/native-check-dependencies');
const modules = path.join(root, 'node_modules');
const target = path.join(directory, 'node_modules');
await mkdir(directory, {recursive: true});
const existing = await lstat(modules).catch(error => { if (error.code !== 'ENOENT') throw error; });
if (existing) assert.equal(await realpath(modules), await realpath(target), 'Use a fresh checkout; preserve the existing install');
const {overrides} = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const manifest = {name: 'desktop-native-source-check', version: '1.0.0', private: true, devDependencies, ...(overrides && {overrides})};
await writeFile(path.join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
await writeFile(path.join(directory, 'package-lock.json'), JSON.stringify({name: manifest.name, version: manifest.version,
  lockfileVersion: full.lockfileVersion, requires: true, packages: {'': manifest, ...Object.fromEntries(selected)}}) + '\n');
assert.ok(process.env.npm_execpath, 'Run npm run prepare:source-check to use the current npm CLI');
execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--prefix', directory, '--ignore-scripts', '--no-audit', '--no-fund'],
  {cwd: root, stdio: 'inherit'});
if (!existing) await symlink(target, modules, process.platform === 'win32' ? 'junction' : 'dir');
execFileSync(process.execPath, [path.join(target, 'electron/install.js')], {cwd: root, stdio: 'inherit'});
execFileSync(process.execPath, [path.join(root, 'scripts/prepare-standard-extension-compiler.mjs')], {cwd: root, stdio: 'inherit'});
console.log(JSON.stringify({nativeDependencyPackages: selected.size, roots: devDependencies}));
