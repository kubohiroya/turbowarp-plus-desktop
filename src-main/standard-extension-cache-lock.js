const {spawn} = require('node:child_process');

const fail = code => Object.assign(new Error(code), {code});
function acquireCacheLock (executable, filename) {
  return acquireGuard(executable, [filename], code => fail(code === 123 ? 'LOCAL_EXTENSION_SOURCE_BUSY' : 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE'));
}
function watchSourceWorker (executable, pid, timeout, resident) {
  return acquireGuard(executable, [String(pid), String(process.pid), String(timeout), String(resident)], code =>
    code === 0 ? null : fail(code === 123 ? 'LOCAL_EXTENSION_SOURCE_LIMIT' : code === 124 ? 'LOCAL_EXTENSION_SOURCE_TIMEOUT' : 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE'));
}
function acquireGuard (executable, args, errorForExit) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {env: {}, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']});
    const controller = new AbortController();
    let ready = false, releasing = false, bytes = '';
    const exited = new Promise(done => child.once('close', code => { clearTimeout(timer); done(code); }));
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    child.once('error', () => reject(fail('LOCAL_EXTENSION_SOURCE_UNAVAILABLE')));
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      if (ready) { child.kill('SIGKILL'); return; }
      bytes += chunk.toString('ascii');
      if (bytes.length > 6 || !'READY\n'.startsWith(bytes)) { child.kill('SIGKILL'); return; }
      if (bytes === 'READY\n') {
        ready = true; clearTimeout(timer);
        resolve({signal: controller.signal, async release () {
          releasing = true; child.stdin.end();
          const forced = setTimeout(() => child.kill('SIGKILL'), 2000);
          try { await exited; } finally { clearTimeout(forced); }
        }});
      }
    });
    void exited.then(code => {
      if (!ready) reject(errorForExit(code) ?? fail('LOCAL_EXTENSION_SOURCE_UNAVAILABLE'));
      const error = errorForExit(code);
      if (!releasing && error) controller.abort(error);
    });
  });
}
module.exports = {acquireCacheLock, watchSourceWorker};
