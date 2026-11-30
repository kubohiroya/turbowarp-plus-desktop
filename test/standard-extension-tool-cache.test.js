const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {gzipSync} = require('node:zlib');
const {createToolCache, validateDescriptor, writeToolArchive} = require('../src-main/standard-extension-tool-cache');
const {inspectPayload} = require('../src-main/standard-extension-payload');

async function fixture (t, runtime = false) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-tools-test-')));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const source = path.join(root, 'source');
  await fs.mkdir(path.join(source, 'node_modules/test'), {recursive: true});
  await fs.writeFile(path.join(source, 'worker.mjs'), 'owned worker');
  await fs.writeFile(path.join(source, 'node_modules/test/LICENSE'), 'fixed license');
  await fs.writeFile(path.join(source, 'zzz'), '');
  let runtimeLock;
  if (runtime) {
    await fs.mkdir(path.join(source, 'runtime'));
    await fs.writeFile(path.join(source, 'runtime/node.exe'), 'MZfixed runtime');
    await fs.writeFile(path.join(source, 'runtime/LICENSE'), 'runtime license');
    await fs.writeFile(path.join(source, 'runtime/build.json'), 'fixed source and build');
    runtimeLock = {kind: 'windows-offline-node-v1', nodeVersion: '24.22.1', sourceCommit: 'ce7aaf1cee78b8cf0ce17364260535c418d3ed26',
      file: 'runtime/node.exe', sha256: createHash('sha256').update('MZfixed runtime').digest('hex'),
      buildSHA256: createHash('sha256').update('fixed source and build').digest('hex')};
  }
  const lock = {formatVersion: 1, recipe: 'turbowarp-standard-worker-v1', platform: runtime ? 'win32' : process.platform, arch: runtime ? 'x64' : process.arch,
    ...(runtimeLock && {runtime: runtimeLock}), electronVersion: '43.8.4', packages: {'@kubohiroya/sb3-toolchain': {version: '0.31.3'},
      rolldown: {version: '1.3.4', integrity: 'sha512-' + 'A'.repeat(86) + '=='}}, ...inspectPayload(source)};
  await fs.writeFile(path.join(source, 'compiler-lock.json'), JSON.stringify(lock) + '\n');
  const archive = path.join(root, 'payload.twcompiler.gz');
  const download = await writeToolArchive(source, archive);
  download.url = `https://github.com/kubohiroya/turbowarp-plus-desktop/releases/download/toolchains-v1/compiler-${lock.platform}-${lock.arch}-${download.sha256}.twcompiler.gz`;
  const descriptor = {formatVersion: 1, lock, download};
  const bytes = await fs.readFile(archive);
  let calls = 0;
  const held = new Set();
  const options = {descriptor, platform: lock.platform, arch: lock.arch, directory: path.join(root, 'cache'), acquireLock: async filename => {
    if (held.has(filename)) throw Object.assign(new Error(), {code: 'LOCAL_EXTENSION_SOURCE_BUSY'});
    held.add(filename);
    return {signal: new AbortController().signal, release: async () => { held.delete(filename); }};
  }, fetchImpl: async (url, request) => {
    calls++;
    assert.equal(url, download.url);
    assert.equal(request.credentials, 'omit');
    return new Response(bytes, {headers: {'content-length': String(bytes.length)}});
  }};
  return {root, source, options, bytes, calls: () => calls};
}

test('tools are fetched once, verified for every use, shared and cleared without deleting source or projects', async t => {
  const f = await fixture(t);
  const cache = createToolCache(f.options), signal = new AbortController().signal;
  assert.equal(f.calls(), 0);
  assert.equal(cache.environmentInfo().state, 'required');
  assert.equal(cache.environmentInfo().toolDownloadBytes, f.bytes.length);
  const first = await cache.use(signal, ({payload}) => fs.readFile(path.join(payload, 'worker.mjs'), 'utf8'));
  assert.equal(first, 'owned worker');
  assert.equal(cache.environmentInfo().state, 'ready');
  assert.equal(cache.environmentInfo().toolDownloadBytes, 0);
  await createToolCache(f.options).use(signal, () => {});
  assert.equal(f.calls(), 1);
  let payload;
  await cache.use(signal, input => { payload = input.payload; });
  await fs.writeFile(path.join(payload, 'worker.mjs'), 'tampered worker');
  assert.equal(cache.environmentInfo().state, 'required');
  await cache.use(signal, () => {});
  assert.equal(f.calls(), 2);
  assert.deepEqual(await cache.clear(), {cleared: true});
  assert.equal(cache.environmentInfo().state, 'required');
  assert.equal(await fs.readFile(path.join(f.source, 'worker.mjs'), 'utf8'), 'owned worker');
});

test('cache deletion and another manager cannot race an active tool lease', async t => {
  const f = await fixture(t), cache = createToolCache(f.options), signal = new AbortController().signal;
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  const running = cache.use(signal, async () => { entered(); await new Promise(resolve => { release = resolve; }); });
  await ready;
  await assert.rejects(cache.clear(), {code: 'LOCAL_EXTENSION_SOURCE_BUSY'});
  await assert.rejects(createToolCache(f.options).clear(), {code: 'LOCAL_EXTENSION_SOURCE_BUSY'});
  release(); await running;
  await cache.clear();
});

test('a filesystem alias returns the canonical compiler path required by the OS policy', async t => {
  const f = await fixture(t);
  const actual = path.join(f.root, 'actual'); await fs.mkdir(actual);
  const alias = path.join(f.root, 'alias'); await fs.symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const cache = createToolCache({...f.options, directory: alias});
  await cache.use(new AbortController().signal, async ({payload}) => {
    assert.equal(payload, await fs.realpath(payload));
    assert.ok(payload.startsWith(actual + path.sep));
  });
});

test('hash, length, inflated bytes, truncation and unexpected data failures leave no partial tool cache', async t => {
  const f = await fixture(t);
  for (const mutation of [bytes => Buffer.from(bytes).fill(0, 15, 25), bytes => bytes.subarray(0, bytes.length - 4),
    () => gzipSync(Buffer.from('TWCP1\n' + 'x'.repeat(10000))), () => gzipSync(Buffer.from('TWCP1\n'))]) {
    const bytes = mutation(f.bytes);
    const descriptor = structuredClone(f.options.descriptor);
    // Give malformed containers a valid transport digest to exercise the independent file boundary.
    descriptor.download.bytes = bytes.length;
    descriptor.download.sha256 = createHash('sha256').update(bytes).digest('hex');
    descriptor.download.url = descriptor.download.url.replace(/[a-f0-9]{64}(?=\.twcompiler)/u, descriptor.download.sha256);
    const cache = createToolCache({...f.options, descriptor, fetchImpl: async () => new Response(bytes)});
    await assert.rejects(cache.use(new AbortController().signal, () => assert.fail('Invalid payload ran')));
    assert.equal(cache.environmentInfo().state, 'required');
    const root = path.join(f.options.directory, 'extension-tools-v1', process.platform + '-' + process.arch);
    assert.deepEqual(await fs.readdir(root), []);
  }
});

test('transport digest mismatch and cancellation permit a clean retry', async t => {
  const f = await fixture(t), controller = new AbortController();
  const bad = createToolCache({...f.options, fetchImpl: async () => new Response(Buffer.alloc(f.bytes.length))});
  await assert.rejects(bad.use(controller.signal, () => assert.fail('Corrupt download ran')));
  const aborted = createToolCache({...f.options, fetchImpl: async () => {
    controller.abort(); return new Response(f.bytes);
  }});
  await assert.rejects(aborted.use(controller.signal, () => assert.fail('Cancelled download ran')));
  await createToolCache(f.options).use(new AbortController().signal, () => {});
  assert.equal(f.calls(), 1);
});

test('only the application descriptor chooses safe platform-specific files and a pinned release asset', async t => {
  const f = await fixture(t);
  for (const file of ['../outside', '/absolute', 'C:/outside', 'node_modules/../../outside', 'a\\b', 'CON', 'file.', 'a:b']) {
    const descriptor = structuredClone(f.options.descriptor);
    descriptor.lock.files[0].file = file;
    assert.throws(() => validateDescriptor(descriptor));
  }
  for (const url of ['http://github.com/unsafe', 'https://example.com/compiler', f.options.descriptor.download.url + '?token=secret']) {
    const descriptor = structuredClone(f.options.descriptor);
    descriptor.download.url = url;
    assert.throws(() => createToolCache({...f.options, descriptor}));
  }
  const redirected = createToolCache({...f.options, fetchImpl: async () =>
    new Response(null, {status: 302, headers: {location: 'https://example.com/stolen'}})});
  await assert.rejects(redirected.use(new AbortController().signal, () => assert.fail('Untrusted redirect ran')));
});


test('runtime members account exact transport bytes and a forged cache lock cannot bless a modified executable', async t => {
  const f = await fixture(t, true), cache = createToolCache(f.options), signal = new AbortController().signal;
  const info = cache.environmentInfo(); assert.equal(f.calls(), 0);
  assert.ok(info.additionalRuntimeDownloadBytes > 0 && info.toolDownloadBytes > 0);
  assert.equal(info.additionalRuntimeDownloadBytes + info.toolDownloadBytes, f.bytes.length);
  let payload;
  await cache.use(signal, async result => {
    payload = result.payload;
    assert.equal(result.acquisition.additionalRuntimeDownloadBytes, info.additionalRuntimeDownloadBytes);
    assert.equal(result.acquisition.toolDownloadBytes, info.toolDownloadBytes);
    assert.equal(await fs.readFile(path.join(payload, 'runtime/node.exe'), 'utf8'), 'MZfixed runtime');
  });
  const bytes = Buffer.from('MZfixed runtime').fill(1);
  await fs.writeFile(path.join(payload, 'runtime/node.exe'), bytes);
  const lockFile = path.join(payload, 'compiler-lock.json');
  const forged = JSON.parse(await fs.readFile(lockFile, 'utf8'));
  forged.runtime.sha256 = createHash('sha256').update(bytes).digest('hex');
  forged.files.find(item => item.file === forged.runtime.file).sha256 = forged.runtime.sha256;
  await fs.writeFile(lockFile, JSON.stringify(forged) + '\n');
  assert.equal(cache.environmentInfo().state, 'required');
  await cache.use(signal, async result => assert.equal(await fs.readFile(path.join(result.payload, 'runtime/node.exe'), 'utf8'), 'MZfixed runtime'));
  assert.equal(f.calls(), 2);
  await cache.use(signal, result => {
    assert.equal(result.acquisition.toolDownloadBytes, 0); assert.equal(result.acquisition.additionalRuntimeDownloadBytes, 0);
  });
  assert.equal(cache.environmentInfo().additionalRuntimeDownloadBytes, 0);
  for (const runtimeBytes of [0, -1, f.bytes.length + 1]) {
    const descriptor = structuredClone(f.options.descriptor); descriptor.download.runtimeBytes = runtimeBytes;
    assert.throws(() => validateDescriptor(descriptor, 'win32', 'x64'));
  }
});
