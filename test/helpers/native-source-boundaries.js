// Shared OS boundary checks for the product and the experimental offline runtime.
module.exports = function registerNativeSourceBoundaries (options = {}) {
  const assert = require('node:assert/strict');
  const {spawn, spawnSync} = require('node:child_process');
  const fs = require('node:fs/promises');
  const net = require('node:net');
  const os = require('node:os');
  const path = require('node:path');
  const {test} = require('node:test');
  const {setTimeout: delay} = require('node:timers/promises');
  const productRoot = process.env.TW_PLUS_SOURCE_BUILD_APP_ASAR || path.resolve(__dirname, '../..');
  const productModule = name => require.resolve(path.join(productRoot, 'src-main', name));
  const {runSourceWorker} = require(productModule('standard-extension-source-build'));
  const {acquireCacheLock} = require(productModule('standard-extension-cache-lock'));

  const executable = process.env.TW_PLUS_SOURCE_BUILD_ELECTRON;
  const workerExecutable = options.workerExecutable || executable;
  const offlineRuntime = options.offlineRuntime === true;
  const required = process.env.TW_PLUS_SOURCE_BUILD_REQUIRED === '1';
  const resources = process.env.TW_PLUS_SOURCE_BUILD_RESOURCES;
  const tools = resources ? path.join(resources, 'standard-extension-tools', process.arch) :
    path.resolve(__dirname, '../../dist-standard-extension-tools', process.arch);
  const signal = () => new AbortController().signal;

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
      // Match the product worker: consume the request only after the native guard is ready.
      await fs.writeFile(worker, `process.stdin.resume();process.stdin.on('end',()=>{
        console.log(JSON.stringify({pid:process.pid}));setTimeout(()=>process.exit(0),10000);
      });`);
      const options = {executable: workerExecutable, offlineRuntime, appRoot: path.resolve(executable, '../..'), worker,
        helper: path.join(tools, process.platform === 'win32' ? 'source-sandbox.exe' : 'source-sandbox')};
      const parent = spawn(process.execPath, ['-e', `
        const cp=require('node:child_process'),original=cp.spawn;
        const locks=require(${JSON.stringify(productModule('standard-extension-cache-lock'))});
        const originalWatch=locks.watchSourceWorker;
        locks.watchSourceWorker=(...args)=>originalWatch(...args).then(guard=>{
          console.error('CANARY:guard-ready');return guard;
        });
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
      let stderr = '';
      const pid = await new Promise((resolve, reject) => {
        let bytes = '';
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
      if (!stopped) {
        t.diagnostic(JSON.stringify({pid, stderr}));
        if (process.platform === 'darwin') t.diagnostic(spawnSync('/bin/ps', ['-p', String(pid), '-o', 'pid=,ppid=,stat=,comm='],
          {encoding: 'utf8', timeout: 1000}).stdout || 'Process state unavailable');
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
      const options = {executable: await fs.realpath(workerExecutable), offlineRuntime, appRoot: path.resolve(executable, '../..'), worker,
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

};
