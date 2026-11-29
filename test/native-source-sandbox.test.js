const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {setTimeout: delay} = require('node:timers/promises');
const productRoot = process.env.TW_PLUS_SOURCE_BUILD_APP_ASAR || path.resolve(__dirname, '..');
const productModule = name => require.resolve(path.join(productRoot, 'src-main', name));
const {runSourceWorker, createStandardExtensionBuilder} = require(productModule('standard-extension-source-build'));
const {openDirectory, readDevelopmentFile} = require(productModule('local-extension-development'));
const {acquireCacheLock} = require(productModule('standard-extension-cache-lock'));

const executable = process.env.TW_PLUS_SOURCE_BUILD_ELECTRON;
const required = process.env.TW_PLUS_SOURCE_BUILD_REQUIRED === '1';
const resources = process.env.TW_PLUS_SOURCE_BUILD_RESOURCES;
const tools = resources ? path.join(resources, 'standard-extension-tools', process.arch) :
  path.resolve(__dirname, '../dist-standard-extension-tools', process.arch);
const signal = () => new AbortController().signal;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('native source tests require a real runtime when selected by the acceptance workflow', () => {
  if (required) assert.ok(executable, 'A native acceptance run must not silently skip the host');
});

test('the kernel cache lease rejects other processes and is released when its owner dies',
  {skip: !executable, timeout: 15_000}, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-native-lock-')));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const helper = path.join(tools, process.platform === 'win32' ? 'source-cache-lock.exe' : 'source-cache-lock');
    const filename = path.join(root, 'stable.lock');
    const first = await acquireCacheLock(helper, filename);
    await assert.rejects(acquireCacheLock(helper, filename), {code: 'LOCAL_EXTENSION_SOURCE_BUSY'});
    await first.release();
    const parent = spawn(process.execPath, ['-e', `
      require(${JSON.stringify(productModule('standard-extension-cache-lock'))})
        .acquireCacheLock(${JSON.stringify(helper)},${JSON.stringify(filename)}).then(()=>console.log('READY'));
    `], {env: {ELECTRON_RUN_AS_NODE: '1'}, stdio: ['ignore', 'pipe', 'pipe']});
    t.after(() => parent.kill('SIGKILL'));
    await new Promise((resolve, reject) => {
      let bytes = '';
      parent.stdout.on('data', chunk => { bytes += chunk; if (bytes.includes('READY')) resolve(); });
      parent.once('error', reject); parent.once('exit', code => reject(new Error('Lease owner exited early: ' + code)));
    });
    await assert.rejects(acquireCacheLock(helper, filename), {code: 'LOCAL_EXTENSION_SOURCE_BUSY'});
    parent.kill('SIGKILL');
    await new Promise(resolve => parent.once('close', resolve));
    let recovered;
    for (let attempt = 0; attempt < 20; attempt++) {
      try { recovered = await acquireCacheLock(helper, filename); break; }
      catch (error) { if (error.code !== 'LOCAL_EXTENSION_SOURCE_BUSY') throw error; await delay(50); }
    }
    assert.ok(recovered, 'Parent death must release the same kernel-owned lock without deleting its path');
    await recovered.release();
  });

test('the operating system supervisor terminates a worker when its JavaScript owner dies',
  {skip: !executable, timeout: 20_000}, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-native-owner-')));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const worker = path.join(root, 'wait.cjs');
    await fs.writeFile(worker, 'console.log(JSON.stringify({pid:process.pid}));setTimeout(()=>process.exit(0),10000);');
    const options = {executable, appRoot: path.resolve(executable, '../..'), worker,
      helper: path.join(tools, process.platform === 'win32' ? 'source-sandbox.exe' : 'source-sandbox')};
    const parent = spawn(process.execPath, ['-e', `
      const cp=require('node:child_process'),original=cp.spawn;
      cp.spawn=(command,args,options)=>{const child=original(command,args,options);
        if(command==='/usr/bin/sandbox-exec'||(command===${JSON.stringify(options.helper)}&&args.includes(${JSON.stringify(worker)}))) {
          child.stdout.on('data',chunk=>process.stdout.write(chunk));
        }
        return child;};
      require(${JSON.stringify(productModule('standard-extension-source-build'))})
        .runSourceWorker(${JSON.stringify(options)},'[]',new AbortController().signal,
          {diagnostics:value=>console.error(JSON.stringify(value))}).catch(()=>{});
    `], {env: {ELECTRON_RUN_AS_NODE: '1'}, stdio: ['ignore', 'pipe', 'pipe']});
    t.after(() => parent.kill('SIGKILL'));
    const pid = await new Promise((resolve, reject) => {
      let bytes = '', stderr = '';
      parent.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk; });
      parent.stdout.on('data', chunk => { bytes += chunk; if (bytes.includes('\n')) {
        try { resolve(JSON.parse(bytes.split('\n')[0]).pid); } catch (error) { reject(error); }
      }});
      parent.once('error', reject); parent.once('exit', code => reject(new Error('Worker owner exited early: ' + code + ' ' + stderr)));
    });
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    parent.kill('SIGKILL');
    await new Promise(resolve => parent.once('close', resolve));
    let stopped = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') { stopped = true; break; } }
      await delay(50);
    }
    assert.ok(stopped, 'A dead main process must not leave its worker alive');
  });

test('the native backend denies external data, filesystem changes, subprocesses, signals, sockets and leaked environment',
  {skip: !executable, timeout: 60_000}, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tw-native-boundary-')));
    t.after(() => fs.rm(root, {recursive: true, force: true}));
    const compiler = path.join(root, 'compiler'); await fs.mkdir(compiler);
    const worker = path.join(compiler, 'probe.cjs');
    const privateFile = path.join(root, 'private.txt'); await fs.writeFile(privateFile, 'canary data');
    const outside = spawn(executable, ['-e', 'setTimeout(()=>{}, 59000)'], {env: {ELECTRON_RUN_AS_NODE: '1'}, stdio: 'ignore'});
    t.after(() => outside.kill('SIGKILL'));
    let connections = 0;
    const server = net.createServer(socket => { connections++; socket.end(); });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const accepted = new Promise(resolve => server.once('connection', resolve));
    await new Promise((resolve, reject) => {
      const connection = net.connect(server.address().port, '127.0.0.1');
      connection.once('error', reject); connection.once('connect', () => { connection.destroy(); resolve(); });
    });
    await accepted; assert.equal(connections, 1, 'The unconfined oracle must reach the listener'); connections = 0;
    await fs.writeFile(worker, `
      const fs=require('node:fs'), net=require('node:net'), child=require('node:child_process');
      const denied=operation=>{try{operation();return 'allowed';}catch(error){return error.code;}};
      const results={read:denied(()=>fs.readFileSync(${JSON.stringify(privateFile)})),
        write:denied(()=>fs.writeFileSync(${JSON.stringify(path.join(compiler, 'written'))},'x')),
        chmod:denied(()=>fs.chmodSync(${JSON.stringify(worker)},0o777)),
        signal:denied(()=>process.kill(${outside.pid},'SIGTERM')),
        spawn:(()=>{process.stderr.write('CANARY:spawn\\n');
          const result=child.spawnSync(process.execPath,['-e','process.exit(0)'],{stdio:'inherit'});
          process.stderr.write('CANARY:spawn-done\\n');return result.error?.code??'allowed';})(),
        env:Object.keys(process.env).sort()};
      const connection=net.connect(${server.address().port},'127.0.0.1');
      process.stderr.write('CANARY:network\\n');
      let finished=false;
      const deadline=setTimeout(()=>finish('ETIMEDOUT'),1500);
      const finish=network=>{if(finished)return;finished=true;clearTimeout(deadline);connection.destroy();results.network=network;
        console.log(JSON.stringify({formatVersion:1,files:[['result',Buffer.from(JSON.stringify(results)).toString('base64')],['a',''],['b',''],['c','']]}));};
      connection.once('connect',()=>finish('allowed'));connection.once('error',error=>finish(error.code));
    `);
    const options = {executable: await fs.realpath(executable), appRoot: path.resolve(executable, '../..'), worker,
      helper: path.join(tools, process.platform === 'win32' ? 'source-sandbox.exe' : 'source-sandbox')};
    const run = (controller = signal(), budget) => runSourceWorker(options, '[]', controller,
      {...budget, diagnostics: value => t.diagnostic(JSON.stringify(value))});
    const result = JSON.parse((await run()).files.get('result'));
    for (const name of ['read', 'write', 'chmod', 'signal', 'spawn', 'network']) {
      assert.notEqual(result[name], 'allowed', name + ' must be denied by the operating system');
      if (name === 'network' && process.platform === 'win32' && result[name] === 'ETIMEDOUT') continue;
      assert.match(result[name], /^(EACCES|EPERM|EIO|ENOSYS|UNKNOWN)$/u, name);
    }
    assert.equal(connections, 0, 'No isolated connection may reach the positively verified listener');
    assert.deepEqual(result.env.map(name => name.toUpperCase()).sort(),
      ['ELECTRON_RUN_AS_NODE', 'RAYON_NUM_THREADS', ...(process.platform === 'win32' ? ['SYSTEMROOT'] : []), 'UV_THREADPOOL_SIZE'].sort());
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'canary data');
    await assert.rejects(fs.access(path.join(compiler, 'written')), {code: 'ENOENT'});
    await fs.writeFile(worker, 'process.stdout.write("x".repeat(32768)); setTimeout(()=>{},10000);');
    await assert.rejects(run(undefined, {outputLimit: 1024}), {code: 'LOCAL_EXTENSION_SOURCE_LIMIT'});
    await fs.writeFile(worker, 'setTimeout(()=>{},10000);');
    await assert.rejects(run(undefined, {timeoutMs: 400}), {code: 'LOCAL_EXTENSION_SOURCE_TIMEOUT'});
    const cancelled = new AbortController(), running = run(cancelled.signal);
    await delay(300); cancelled.abort();
    await assert.rejects(running, {code: 'LOCAL_EXTENSION_SOURCE_CANCELLED'});
    await fs.writeFile(worker, 'const buffers=[];setInterval(()=>buffers.push(Buffer.alloc(8*1024*1024,1)),40);');
    await assert.rejects(run(undefined, {residentLimit: 128 * 1024 * 1024, sampleMs: 20, timeoutMs: 8000}),
      {code: 'LOCAL_EXTENSION_SOURCE_LIMIT'});
    if (process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE) await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-boundary.json',
      JSON.stringify({platform: process.platform, arch: process.arch, operations: result, networkPositiveOracle: true, isolatedConnections: connections,
        outputLimit: true, timeout: true, cancellation: true, memoryLimit: true}, null, 2) + '\n');
  });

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
    assert.equal(first.measurements.toolDownloadBytes, descriptor.download.bytes);
    assert.equal(second.measurements.toolDownloadBytes, 0);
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
    const capacity = builder.environmentInfo();
    await builder.clearTools(); assert.equal(builder.environmentInfo().state, 'required');
    assert.deepEqual((await builder.buildResult(source, signal())).files, first.files); assert.equal(downloads, 2);
    await assert.rejects(fs.access(path.join(sourceRoot, 'node_modules')), {code: 'ENOENT'});
    await assert.rejects(fs.access(path.join(sourceRoot, 'dist')), {code: 'ENOENT'});
    if (process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE) await fs.writeFile(process.env.TW_PLUS_SOURCE_BUILD_EVIDENCE + '-compiler.json',
      JSON.stringify({platform: process.platform, arch: process.arch, descriptor, capacity, first: first.measurements,
        repeat: second.measurements, anotherExtension: other.measurements, downloads,
        outputs: Object.fromEntries([...first.files].map(([name, bytes]) => [name, sha256(bytes)])), receipt: github.receipt,
        clearedAndRebuilt: true}, null, 2) + '\n');
  });
