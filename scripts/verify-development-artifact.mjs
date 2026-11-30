import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, promises as fs} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import asar from '@electron/asar';
import {FuseState, FuseV1Options, getCurrentFuseWire} from '@electron/fuses';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const sha256 = async filename => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
};

export async function verifyExtractedProduct ({executable, resources, expectedBuildInfo}) {
  const archive = path.join(resources, 'app.asar');
  assert.equal((await getCurrentFuseWire(executable))[FuseV1Options.RunAsNode], FuseState.ENABLE,
    'The extracted product must guarantee headless Node mode');
  assert.equal(await fs.lstat(path.join(resources, 'standard-extension-compiler')).then(() => true, () => false), false,
    'The extracted product must not contain the downloadable compiler');
  const files = await fs.readdir(path.join(root, 'src-main'), {withFileTypes: true});
  for (const file of files.filter(file => file.isFile() && /\.(?:js|mjs)$/u.test(file.name))) {
    assert.deepEqual(asar.extractFile(archive, path.join('src-main', file.name)), await fs.readFile(path.join(root, 'src-main', file.name)),
      'The extracted product differs from the source under test: ' + file.name);
  }
  assert.deepEqual(asar.extractFile(archive, path.join('config', 'feature-flags.js')), await fs.readFile(path.join(root, 'config/feature-flags.js')),
    'The product must retain the reviewed startup flags');
  const buildInfo = JSON.parse(asar.extractFile(archive, path.join('dist-renderer-webpack', 'editor', 'plus-gui', 'build-info.json')));
  assert.deepEqual(buildInfo, expectedBuildInfo, 'The extracted renderer belongs to another build');
  const tools = path.join(resources, 'standard-extension-tools', process.arch);
  const descriptor = JSON.parse(await fs.readFile(path.join(tools, 'descriptor.json'), 'utf8'));
  assert.deepEqual(descriptor, JSON.parse(await fs.readFile(path.join(root, 'dist-standard-extension-tools', process.arch, 'descriptor.json'), 'utf8')),
    'The final archive must retain its original descriptor');
  const helperHashes = {};
  for (const name of ['sandbox-lock.json', 'cache-lock.json']) {
    const lock = JSON.parse(await fs.readFile(path.join(tools, name), 'utf8'));
    assert.match(lock.file, /^source-(?:sandbox|cache-lock)(?:\.exe)?$/u);
    assert.equal(await sha256(path.join(tools, lock.file)), lock.sha256, 'A final helper differs from its integrity lock');
    helperHashes[lock.file] = lock.sha256;
    if (lock.probeFile) {
      assert.equal(lock.probeFile, 'source-runtime-probe.exe');
      assert.equal(await sha256(path.join(tools, lock.probeFile)), lock.probeSHA256, 'A final policy probe differs from its integrity lock');
      helperHashes[lock.probeFile] = lock.probeSHA256;
    }
  }
  execFileSync(process.execPath, ['scripts/verify-native-source-host.mjs'], {cwd: root, stdio: 'inherit', timeout: 180_000,
    env: {...process.env, TW_PLUS_SOURCE_BUILD_ELECTRON: executable, TW_PLUS_SOURCE_BUILD_RESOURCES: resources,
      TW_PLUS_SOURCE_BUILD_APP_ASAR: archive}});
  const native = JSON.parse(await fs.readFile(path.join(root, 'dist/native-source-evidence/native-compiler.json'), 'utf8'));
  assert.equal(native.clearedAndRebuilt, true);
  assert.deepEqual(native.outputs, {
    'example-extension.js': '6c77149bb4d28879c64bf98c12a9110afba1887bbb5892129e17d68da8b7e0e6',
    'extension-manifest.json': '0e1dae3ad294b491feeb1f3ca7b8b9fa60e1eb794547e1040b3f39d8ce905b0d',
    'example-extension.js.map': 'ebbe4075a87d6e0c88c62d98b35599373162e988c2b97c85d78a33d6c721b326',
    'extension-development.json': '057c89feee50d19f7dc8ec716e7e43b9daf586006505ce5b85a8849aa04915e7'
  }, 'The final product must reproduce all four accepted Template outputs');
  return {platform: process.platform, arch: process.arch, headless: true, applicationCode: 'extracted app.asar',
    executableSHA256: await sha256(executable), appAsarSHA256: await sha256(archive), buildInfo,
    helperHashes, compilerDownload: descriptor.download,
    nativeTests: JSON.parse(await fs.readFile(path.join(root, 'dist/native-source-evidence/native-summary.json'), 'utf8')),
    outputSHA256: native.outputs, clearedAndRebuilt: true};
}

async function verifyArtifact (filename) {
  assert.ok(['linux', 'win32'].includes(process.platform) && process.arch === 'x64', 'Use the native Linux/Windows x64 host');
  const artifact = await fs.realpath(filename);
  const expectedBuildInfo = JSON.parse(await fs.readFile(path.join(root, 'dist-renderer-webpack/editor/plus-gui/build-info.json'), 'utf8'));
  const stage = await fs.mkdtemp(path.join(tmpdir(), 'tw-final-product-'));
  try {
    let app;
    if (process.platform === 'linux') {
      assert.equal(path.extname(artifact), '.AppImage');
      // This fixed AppImage runtime command extracts files without launching Electron or mounting FUSE.
      execFileSync(artifact, ['--appimage-extract'], {cwd: stage, stdio: 'ignore', timeout: 120_000});
      app = path.join(stage, 'squashfs-root');
    } else {
      assert.equal(path.extname(artifact), '.exe');
      assert.equal(require('app-builder-lib/package.json').version, '26.18.0');
      assert.equal(process.env.ELECTRON_BUILDER_7ZIP_PATH, undefined, 'Use the pinned builder extraction tool');
      const sevenZip = await require('app-builder-lib/out/toolsets/7zip').getPath7za();
      const installer = path.join(stage, 'installer'); app = path.join(stage, 'app');
      // Inspect the installer as an archive; never run the NSIS installation program.
      execFileSync(sevenZip, ['x', '-bd', '-y', '-o' + installer, artifact], {stdio: 'ignore', timeout: 120_000});
      execFileSync(sevenZip, ['x', '-bd', '-y', '-o' + app, path.join(installer, '$PLUGINSDIR/app-64.7z')],
        {stdio: 'ignore', timeout: 120_000});
    }
    const executable = path.join(app, process.platform === 'linux' ? 'turbowarp-plus-desktop' : 'TurboWarp Plus Desktop.exe');
    const evidence = await verifyExtractedProduct({executable, resources: path.join(app, 'resources'), expectedBuildInfo});
    evidence.artifact = {name: path.basename(artifact), bytes: (await fs.stat(artifact)).size, sha256: await sha256(artifact)};
    const output = path.join(root, 'dist/native-source-evidence/final-product.json');
    await fs.writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence));
  } finally { await fs.rm(stage, {recursive: true, force: true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 3, 'Usage: node scripts/verify-development-artifact.mjs <native AppImage|NSIS>');
  await verifyArtifact(process.argv[2]);
}
