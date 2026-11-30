const {createHash, randomUUID} = require('node:crypto');
const {createReadStream, createWriteStream, readFileSync, realpathSync} = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {Readable, Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {createGunzip, createGzip} = require('node:zlib');
const {verifyPayload} = require('./standard-extension-payload');
const {validateRuntime} = require('./standard-extension-runtime');

const MiB = 1024 * 1024;
const magic = Buffer.from('TWCP1\n');
const fail = code => Object.assign(new Error(code), {code});
const unavailable = () => fail('LOCAL_EXTENSION_SOURCE_UNAVAILABLE');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const safeName = name => typeof name === 'string' && name.length <= 512 &&
  name.split('/').every(part => /^[A-Za-z0-9_@+.-]+$/u.test(part) && !/^\.+$/u.test(part) &&
    !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));

function validateDescriptor (descriptor, platform = process.platform, arch = process.arch) {
  const {lock, download} = descriptor ?? {};
  if (descriptor?.formatVersion !== 1 || lock?.formatVersion !== 1 ||
      lock.recipe !== 'turbowarp-standard-worker-v1' || lock.platform !== platform || lock.arch !== arch ||
      !['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch) ||
      !/^\d+\.\d+\.\d+$/u.test(lock.electronVersion) ||
      !lock.packages?.['@kubohiroya/sb3-toolchain'] || !lock.packages?.rolldown ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(lock.packages.rolldown.integrity) ||
      !Array.isArray(lock.files) || !lock.files.length || lock.files.length > 4096 ||
      !Number.isSafeInteger(lock.bytes) || lock.bytes < 1 || lock.bytes > 128 * MiB ||
      !Number.isSafeInteger(download?.bytes) || download.bytes < 1 || download.bytes > 64 * MiB ||
      !/^[a-f0-9]{64}$/u.test(download.sha256)) throw unavailable();
  const expected = `https://github.com/kubohiroya/turbowarp-plus-desktop/releases/download/toolchains-v1/compiler-${platform}-${arch}-${download.sha256}.twcompiler.gz`;
  if (download.url !== expected) throw unavailable();
  let previous = '', bytes = 0;
  const names = new Set();
  for (const file of lock.files) {
    if (!safeName(file.file) || file.file === 'compiler-lock.json' || file.file <= previous ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 64 * MiB ||
        !/^[a-f0-9]{64}$/u.test(file.sha256)) throw unavailable();
    for (let parent = path.posix.dirname(file.file); parent !== '.'; parent = path.posix.dirname(parent)) {
      if (names.has(parent)) throw unavailable();
    }
    previous = file.file;
    names.add(file.file);
    bytes += file.size;
  }
  if (bytes !== lock.bytes || !names.has('worker.mjs')) throw unavailable();
  const runtime = validateRuntime(lock);
  if (runtime ? !Number.isSafeInteger(download.runtimeBytes) || download.runtimeBytes < 1 || download.runtimeBytes >= download.bytes :
    download.runtimeBytes !== undefined && download.runtimeBytes !== 0) throw unavailable();
  return JSON.parse(JSON.stringify(descriptor));
}

// The container has no path fields. The application descriptor supplies the exact ordered files and lengths.
async function writeToolArchive (root, output) {
  const lock = JSON.parse(await fs.readFile(path.join(root, 'compiler-lock.json'), 'utf8'));
  verifyPayload(root, lock.arch, lock.platform);
  const file = await fs.open(output, 'wx', 0o600);
  await file.close();
  // Independent gzip members preserve the TWCP1 byte stream while attributing
  // the exact compressed runtime bytes without double-counting the compiler.
  const groups = [];
  for (const item of lock.files) {
    const runtime = Boolean(lock.runtime && item.file.startsWith('runtime/'));
    if (groups.at(-1)?.runtime !== runtime) groups.push({runtime, files: []});
    groups.at(-1).files.push(item);
  }
  let runtimeBytes = 0, before = 0;
  for (const [index, group] of groups.entries()) {
    async function *contents () {
      if (index === 0) yield magic;
      for (const item of group.files) yield *createReadStream(path.join(root, item.file));
    }
    await pipeline(Readable.from(contents()), createGzip({level: 9}), createWriteStream(output, {flags: 'a', mode: 0o600}));
    const size = (await fs.stat(output)).size;
    if (group.runtime) runtimeBytes += size - before;
    before = size;
  }
  const data = await fs.readFile(output);
  return {bytes: data.length, sha256: sha256(data), ...(lock.runtime && {runtimeBytes})};
}

async function extractToolArchive (archive, staging, descriptor, signal) {
  const files = descriptor.lock.files;
  let index = -1, offset = 0, handle, hash, observed = 0;
  const expectedBytes = descriptor.lock.bytes + magic.length;
  try {
    for await (const chunk of createReadStream(archive).pipe(createGunzip())) {
      signal.throwIfAborted();
      observed += chunk.length;
      if (observed > expectedBytes) throw unavailable();
      let cursor = 0;
      while (cursor < chunk.length || (index >= 0 && index < files.length && files[index].size === 0)) {
        if (index === -1) {
          const length = Math.min(magic.length - offset, chunk.length - cursor);
          if (!chunk.subarray(cursor, cursor + length).equals(magic.subarray(offset, offset + length))) throw unavailable();
          cursor += length; offset += length;
          if (offset !== magic.length) continue;
          index = 0; offset = 0;
        }
        if (index === files.length) { if (cursor !== chunk.length) throw unavailable(); break; }
        const item = files[index];
        if (!handle) {
          const name = path.join(staging, item.file);
          await fs.mkdir(path.dirname(name), {recursive: true, mode: 0o700});
          handle = await fs.open(name, 'wx', 0o600);
          hash = createHash('sha256');
        }
        const length = Math.min(item.size - offset, chunk.length - cursor);
        const bytes = chunk.subarray(cursor, cursor + length);
        await handle.writeFile(bytes);
        hash.update(bytes); offset += length; cursor += length;
        if (offset === item.size) {
          await handle.close(); handle = undefined;
          if (hash.digest('hex') !== item.sha256) throw unavailable();
          index++; offset = 0;
        }
      }
    }
    if (observed !== expectedBytes || index !== files.length) throw unavailable();
    await fs.writeFile(path.join(staging, 'compiler-lock.json'), JSON.stringify(descriptor.lock) + '\n', {flag: 'wx', mode: 0o600});
  } finally { await handle?.close(); }
}

async function fetchArchive (download, filename, signal, fetchImpl = fetch) {
  let url = download.url;
  const deadline = AbortSignal.timeout(60_000);
  signal = AbortSignal.any([signal, deadline]);
  let response;
  for (let redirects = 0; redirects <= 3; redirects++) {
    signal.throwIfAborted();
    response = await fetchImpl(url, {signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: {'Accept': 'application/octet-stream'}});
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = new URL(response.headers.get('location'), url);
    await response.body?.cancel();
    if (next.protocol !== 'https:' || next.username || next.password || next.port ||
        !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)) throw unavailable();
    url = next.href;
  }
  if (response?.status !== 200 || !response.body) throw unavailable();
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) !== download.bytes) { await response.body.cancel(); throw unavailable(); }
  let bytes = 0;
  const hash = createHash('sha256');
  const bound = new Transform({transform (chunk, encoding, done) {
    bytes += chunk.length;
    if (bytes > download.bytes) return done(unavailable());
    hash.update(chunk); done(null, chunk);
  }});
  const file = await fs.open(filename, 'wx', 0o600);
  try { await pipeline(Readable.fromWeb(response.body), bound, file.createWriteStream(), {signal}); }
  finally { await file.close(); }
  if (bytes !== download.bytes || hash.digest('hex') !== download.sha256) throw unavailable();
}

function createToolCache ({descriptor, directory, platform = process.platform, arch = process.arch, fetchImpl, acquireLock}) {
  descriptor = validateDescriptor(descriptor, platform, arch);
  if (!path.isAbsolute(directory)) throw unavailable();
  const key = sha256(JSON.stringify(descriptor.lock));
  const installedBytes = descriptor.lock.bytes + Buffer.byteLength(JSON.stringify(descriptor.lock) + '\n');
  const root = path.join(directory, 'extension-tools-v1', platform + '-' + arch);
  const payload = path.join(root, key);
  if (typeof acquireLock !== 'function') throw unavailable();
  const valid = () => {
    const lock = verifyPayload(payload, arch, platform);
    if (JSON.stringify(descriptor.lock) !== JSON.stringify(JSON.parse(readFileSync(path.join(payload, 'compiler-lock.json'))))) throw unavailable();
    return lock;
  };
  let busy = false;
  const exclusive = async operation => {
    if (busy) throw fail('LOCAL_EXTENSION_SOURCE_BUSY');
    busy = true;
    let lease;
    try {
      await fs.mkdir(path.dirname(root), {recursive: true, mode: 0o700});
      lease = await acquireLock(root + '.lock');
      await fs.mkdir(root, {recursive: true, mode: 0o700});
      if ((await fs.lstat(root)).isSymbolicLink() || realpathSync(root) !== path.join(realpathSync(path.dirname(root)), path.basename(root))) throw unavailable();
      lease.signal.throwIfAborted();
      const result = await operation(lease.signal);
      lease.signal.throwIfAborted();
      return result;
    } finally {
      try { await lease?.release(); } finally { busy = false; }
    }
  };
  const removeCacheEntries = async keep => {
    for (const name of await fs.readdir(root)) {
      if (name === keep) continue;
      if (!/^(?:[a-f0-9]{64}|staging-[a-f0-9-]{36}|download-[a-f0-9-]{36})$/u.test(name)) throw unavailable();
      await fs.rm(path.join(root, name), {recursive: true, force: true});
    }
  };
  return {
    environmentInfo () {
      let cached = false;
      try { cached = Boolean(valid()); } catch { /* A damaged cache is replaced on the next explicit build. */ }
      return {kind: 'on-demand', state: cached ? 'ready' : 'required', payloadBytes: descriptor.lock.bytes,
        additionalRuntimeDownloadBytes: cached ? 0 : descriptor.download.runtimeBytes ?? 0,
        toolDownloadBytes: cached ? 0 : descriptor.download.bytes - (descriptor.download.runtimeBytes ?? 0),
        cacheBytes: cached ? installedBytes : 0, temporaryDiskBytes: installedBytes + descriptor.download.bytes};
    },
    async use (signal, operation) {
      return exclusive(async leaseSignal => {
        signal = AbortSignal.any([signal, leaseSignal]);
        signal.throwIfAborted();
        let ready = false;
        let downloadBytes = 0, temporaryDiskBytes = 0;
        try { ready = Boolean(valid()); } catch { /* Download only after the explicit source operation. */ }
        await removeCacheEntries(ready ? key : undefined);
        if (!ready) {
          const nonce = randomUUID();
          const staging = path.join(root, 'staging-' + nonce), archive = path.join(root, 'download-' + nonce);
          try {
            await fetchArchive(descriptor.download, archive, signal, fetchImpl);
            downloadBytes = descriptor.download.bytes;
            await fs.mkdir(staging, {mode: 0o700});
            await extractToolArchive(archive, staging, descriptor, signal);
            temporaryDiskBytes = installedBytes + downloadBytes;
            signal.throwIfAborted();
            await fs.rename(staging, payload);
            valid();
          } finally {
            await fs.rm(staging, {recursive: true, force: true});
            await fs.rm(archive, {force: true});
          }
        }
        signal.throwIfAborted();
        const runtimeBytes = downloadBytes ? descriptor.download.runtimeBytes ?? 0 : 0;
        return operation({payload: await fs.realpath(payload), lock: valid(), acquisition: {
          toolDownloadBytes: downloadBytes - runtimeBytes, additionalRuntimeDownloadBytes: runtimeBytes,
          cacheBytes: installedBytes, temporaryDiskBytes}});
      });
    },
    async clear () { return exclusive(async () => { await removeCacheEntries(); return {cleared: true}; }); }
  };
}

module.exports = {createToolCache, validateDescriptor, writeToolArchive, extractToolArchive, fetchArchive};
