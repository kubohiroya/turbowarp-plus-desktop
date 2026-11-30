const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const productRoot = process.env.TW_PLUS_SOURCE_BUILD_APP_ASAR || path.resolve(__dirname, '..');
const productModule = name => require.resolve(path.join(productRoot, 'src-main', name));
const {createStandardExtensionBuilder} = require(productModule('standard-extension-source-build'));
const {openDirectory, readDevelopmentFile} = require(productModule('local-extension-development'));

const executable = process.env.TW_PLUS_SOURCE_BUILD_ELECTRON;
const resources = process.env.TW_PLUS_SOURCE_BUILD_RESOURCES;
const tools = resources ? path.join(resources, 'standard-extension-tools', process.arch) :
  path.resolve(__dirname, '../dist-standard-extension-tools', process.arch);
const signal = () => new AbortController().signal;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const workerExecutable = process.env.TW_PLUS_SOURCE_BUILD_OFFLINE_RUNTIME || executable;
require('./helpers/native-source-boundaries')({workerExecutable, offlineRuntime: Boolean(process.env.TW_PLUS_SOURCE_BUILD_OFFLINE_RUNTIME)});
if (process.platform === 'win32' && executable) require('./helpers/windows-runtime-entropy')({
  executable: workerExecutable, helper: path.join(tools, 'source-sandbox.exe')});

test('on-demand tools compile local and GitHub snapshots, reuse one cache and rebuild after deletion',
  {skip: !executable, timeout: 90_000}, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-native-tools-')));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const descriptor = JSON.parse(await fs.readFile(path.join(tools, 'descriptor.json'), 'utf8'));
    const archive = path.resolve(__dirname, '../dist-standard-extension-tool-assets', path.basename(descriptor.download.url));
    const compressed = await fs.readFile(archive);
    assert.equal(sha256(compressed), descriptor.download.sha256);
    let downloads = 0;
    const builder = createStandardExtensionBuilder({isPackaged: Boolean(resources), resources, executable, cacheDirectory: root,
      fetchTools: async (url, options) => {
        assert.equal(url, descriptor.download.url); assert.equal(options.credentials, 'omit');
        downloads++; return new Response(compressed, {headers: {'content-length': String(compressed.length)}});
      }});
    assert.ok(builder, 'This native host must expose a verified backend');
    assert.equal(builder.environmentInfo().state, 'required');
    assert.equal(downloads, 0);
    const sourceRoot = path.join(root, 'source'); await fs.mkdir(path.join(sourceRoot, 'src'), {recursive: true});
    const fixture = JSON.parse(await fs.readFile(process.env.TW_PLUS_SOURCE_BUILD_TEMPLATE, 'utf8'));
    for (const [name, bytes] of fixture.files) {
      const file = path.join(sourceRoot, name); await fs.mkdir(path.dirname(file), {recursive: true});
      await fs.writeFile(file, Buffer.from(bytes, 'base64'));
    }
    const source = await builder.read(await openDirectory(sourceRoot), signal(), readDevelopmentFile);
    const first = await builder.buildResult(source, signal());
    const second = await builder.buildResult(source, signal());
    assert.equal(first.measurements.toolDownloadBytes, descriptor.download.bytes - (descriptor.download.runtimeBytes ?? 0));
    assert.equal(first.measurements.additionalRuntimeDownloadBytes, descriptor.download.runtimeBytes ?? 0);
    assert.equal(second.measurements.toolDownloadBytes, 0); assert.equal(second.measurements.additionalRuntimeDownloadBytes, 0);
    assert.ok(first.measurements.temporaryDiskBytes >= descriptor.lock.bytes + descriptor.download.bytes);
    assert.equal(second.measurements.temporaryDiskBytes, 0);
    assert.deepEqual(second.files, first.files); assert.equal(downloads, 1);
    assert.equal(builder.environmentInfo().toolDownloadBytes, 0);
    const github = await builder.buildResult({...source, source: fixture.source}, signal());
    assert.deepEqual(github.files, first.files); assert.equal(downloads, 1);
    assert.deepEqual(github.receipt.source, fixture.source);
    // A second extension uses the same compiler rather than creating extension-specific dependencies.
    const settings = JSON.parse(source.files.get('extension-build.json')).settings;
    const secondSource = {...source, files: new Map(source.files)};
    secondSource.files.set(settings, Buffer.from(JSON.stringify({...JSON.parse(source.files.get(settings)), id: 'secondfixture'})));
    const other = await builder.buildResult(secondSource, signal());
    assert.equal(downloads, 1); assert.equal(JSON.parse(other.files.get('extension-development.json')).id, 'secondfixture');
    let runtimeTamperingRecovered;
    if (descriptor.lock.runtime) {
      assert.equal(first.environment.node, descriptor.lock.runtime.nodeVersion);
      assert.equal(first.environment.electron, undefined);
      const directory = path.join(root, 'extension-tools-v1', process.platform + '-' + process.arch);
      const generation = (await fs.readdir(directory)).find(name => /^[a-f0-9]{64}$/u.test(name));
      await fs.writeFile(path.join(directory, generation, descriptor.lock.runtime.file), 'tampered runtime must never execute');
      assert.equal(builder.environmentInfo().state, 'required');
      assert.deepEqual((await builder.buildResult(source, signal())).files, first.files); assert.equal(downloads, 2);
      runtimeTamperingRecovered = true;
    }
    const capacity = builder.environmentInfo();
    await builder.clearTools(); assert.equal(builder.environmentInfo().state, 'required');
    assert.deepEqual((await builder.buildResult(source, signal())).files, first.files); assert.equal(downloads, descriptor.lock.runtime ? 3 : 2);
    await assert.rejects(fs.access(path.join(sourceRoot, 'node_modules')), {code: 'ENOENT'});
    await assert.rejects(fs.access(path.join(sourceRoot, 'dist')), {code: 'ENOENT'});
    if (process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE) await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-compiler.json',
      JSON.stringify({platform: process.platform, arch: process.arch, descriptor, capacity, first: first.measurements,
        repeat: second.measurements, anotherExtension: other.measurements, downloads,
        outputs: Object.fromEntries([...first.files].map(([name, bytes]) => [name, sha256(bytes)])), receipt: github.receipt,
        clearedAndRebuilt: true, ...(runtimeTamperingRecovered && {runtimeTamperingRecovered})}, null, 2) + '\n');
  });
