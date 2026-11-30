const fail = () => Object.assign(new Error('LOCAL_EXTENSION_SOURCE_UNAVAILABLE'), {code: 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE'});
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

function validateRuntime (lock) {
  if (lock.runtime === undefined) return null;
  const runtime = lock.runtime;
  if (lock.platform !== 'win32' || lock.arch !== 'x64' || runtime?.kind !== 'windows-offline-node-v1' ||
      runtime.nodeVersion !== '24.22.1' || runtime.sourceCommit !== 'ce7aaf1cee78b8cf0ce17364260535c418d3ed26' ||
      runtime.file !== 'runtime/node.exe' || !digest(runtime.sha256) || !digest(runtime.buildSHA256) ||
      Object.keys(runtime).some(key => !['kind', 'nodeVersion', 'sourceCommit', 'file', 'sha256', 'buildSHA256'].includes(key))) throw fail();
  const executable = lock.files?.find(item => item.file === runtime.file);
  const provenance = lock.files?.find(item => item.file === 'runtime/build.json');
  if (!executable || !Number.isSafeInteger(executable.size) || executable.size < 1 || executable.size > 64 * 1024 * 1024 || executable.sha256 !== runtime.sha256 ||
      !provenance || provenance.sha256 !== runtime.buildSHA256 ||
      !lock.files.some(item => item.file === 'runtime/LICENSE')) throw fail();
  return runtime;
}

function verifyRuntimeEnvironment (environment, lock) {
  const runtime = validateRuntime(lock);
  if (environment?.platform !== lock.platform || environment?.arch !== lock.arch ||
      (runtime ? environment.electron !== undefined || environment.node !== runtime.nodeVersion :
        environment.electron !== lock.electronVersion)) throw fail();
}

module.exports = {validateRuntime, verifyRuntimeEnvironment};
