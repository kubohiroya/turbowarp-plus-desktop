import {getExtensionAuthoringHost} from './local-extension-authoring.js';
import {parseExtensionMetadata} from './extension-source-metadata.js';
import {sourceBuildDiagnostics, sourceBuildMeasurements} from './source-build-feedback.mjs';

const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
const digest = /^[a-f0-9]{64}$/u;
const commit = /^[a-f0-9]{40}$/u;
const failure = code => Object.assign(new Error(code), {code});
const invalid = () => failure('GITHUB_EXTENSION_SOURCE_INVALID_RESULT');
const codes = ['GITHUB_EXTENSION_SOURCE_BUSY', 'GITHUB_EXTENSION_SOURCE_UNAVAILABLE',
  'GITHUB_EXTENSION_SOURCE_FETCH_FAILED', 'GITHUB_EXTENSION_SOURCE_BUILD_FAILED',
  'GITHUB_EXTENSION_SOURCE_RATE_LIMIT', 'TIMEOUT',
  'GITHUB_EXTENSION_SOURCE_INVALID_RESULT', 'GITHUB_EXTENSION_SOURCE_EXPIRED',
  'GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE', 'LOCAL_EXTENSION_SOURCE_LIMIT', 'LOCAL_EXTENSION_SOURCE_TIMEOUT',
  'LOCAL_EXTENSION_SOURCE_BUSY', 'LOCAL_EXTENSION_SOURCE_UNAVAILABLE', 'PROJECT_CHANGED', 'PROJECT_BUSY',
  'PROJECT_RECOVERY_REQUIRED', 'DUPLICATE_EXTENSION', 'TRUST_DENIED', 'CANCELLED'];
const errorCode = error => codes.find(code => error?.code === code) ??
  codes.find(code => new RegExp('(^|[^A-Z_])' + code + '([^A-Z_]|$)', 'u').test(error?.message ?? '')) ??
  'GITHUB_EXTENSION_SOURCE_UNAVAILABLE';

export function githubSourceRequest (repository, ref) {
  if (ref !== undefined && typeof ref !== 'string') throw failure('GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE');
  let name = typeof repository === 'string' ? repository.trim() : '';
  if (name.startsWith('https://')) {
    let url;
    try { url = new URL(name); } catch { throw failure('GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE'); }
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) {
      throw failure('GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE');
    }
    name = url.pathname.replace(/^\//u, '').replace(/\/$/u, '');
  }
  const revision = typeof ref === 'string' ? ref.trim() || 'HEAD' : 'HEAD';
  if (!repositoryName.test(name) || revision.length > 128 || /[\u0000-\u0020\u007f]/u.test(revision)) {
    throw failure('GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE');
  }
  return {repository: name, ref: revision};
}

const sameSource = (a, b) => a?.kind === 'github' && a.repository === b?.repository && a.commit === b?.commit;
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const receiptJSON = value => JSON.stringify(value, (_key, part) => part && typeof part === 'object' && !Array.isArray(part) ?
  Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);

async function inspectResult (result, pinned, preserveBuildRecord = false) {
  if (result?.status !== 'ready' || result.id !== pinned.id || !sameSource(result.source, pinned.source) ||
      !digest.test(result.sha256) || result.receipt?.execution !== 'sandboxed' ||
      !sameSource(result.receipt.source, pinned.source) || !Array.isArray(result.files) || result.files.length !== 4) throw invalid();
  const files = new Map(result.files);
  if (files.size !== 4) throw invalid();
  const descriptorBytes = files.get('extension-development.json');
  if (!(descriptorBytes instanceof Uint8Array) || descriptorBytes.length > 8192) throw invalid();
  const descriptor = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(descriptorBytes));
  if (descriptor?.formatVersion !== 1 || descriptor.id !== pinned.id ||
      !/^[a-z0-9][a-z0-9._-]{0,119}\.js$/iu.test(descriptor.bundle?.file) ||
      descriptor.bundle.sha256 !== result.sha256 || result.receipt.outputs?.[descriptor.bundle.file] !== result.sha256) throw invalid();
  const bytes = files.get(descriptor.bundle.file);
  if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 4 * 1024 * 1024) throw invalid();
  const copy = new Uint8Array(bytes);
  if (await sha256(copy) !== result.sha256) throw invalid();
  const metadata = parseExtensionMetadata(new TextDecoder().decode(copy.subarray(0, 64 * 1024)));
  // Creator-provided artwork must not trigger requests while reviewing source input.
  delete metadata.banner;
  const build = preserveBuildRecord ? {receipt: structuredClone(result.receipt), files: [...files].map(([name, bytes]) => {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 4 * 1024 * 1024) throw invalid();
    return [name, new Uint8Array(bytes)];
  })} : undefined;
  return {id: pinned.id, source: Object.freeze({...pinned.source}), sha256: result.sha256, metadata, bytes: copy,
    ...(build && {build}), buildRecord: Boolean(build),
    measurements: sourceBuildMeasurements(result.measurements)};
}

/** Keep a single source candidate tied to the VM that opened it; the Loader owns project changes. */
export function connectGitHubExtensionSourceInstall (vm, host, onChange,
  {pollMs = 250, readyPollMs = 1000, onRecoveryRequired = () => {}} = {}) {
  let current = null;
  let disposed = false;
  let recoveryRequired = false;
  let environment;
  const publish = value => { if (!disposed) onChange({...value, ...(environment && {environment})}); };
  const valid = op => current === op && !op.controller.signal.aborted && !disposed;
  const check = op => { if (!valid(op)) throw failure('CANCELLED'); };
  const release = op => {
    clearTimeout(op.timer);
    if (!op.job || op.released) return Promise.resolve();
    if (!op.releasing) op.releasing = Promise.resolve().then(() => host.cancel(op.job)).catch(() => {}).then(() => {
      op.released = true;
    });
    return op.releasing;
  };
  const finish = op => {
    clearTimeout(op.timer);
    op.unsubscribe?.();
    op.candidate = null;
    if (current === op) current = null;
  };
  const fail = async (op, error, diagnostics) => {
    await release(op);
    if (current !== op) return;
    const interrupted = op.controller.signal.aborted;
    const cancellationError = op.cancellationError;
    finish(op);
    if (error?.code === 'PROJECT_RECOVERY_REQUIRED') {
      recoveryRequired = true;
      publish({phase: 'recovery', error: 'PROJECT_RECOVERY_REQUIRED'});
      if (!disposed) {
        try { onRecoveryRequired(error); } catch { /* The recovery state must survive a presentation failure. */ }
      }
      return;
    }
    publish(interrupted ? cancellationError ? {phase: 'error', error: cancellationError} : {phase: 'idle'} : {phase: 'error', error: errorCode(error),
      diagnostics: sourceBuildDiagnostics(diagnostics)});
  };
  const wait = op => new Promise(resolve => {
    const done = () => { clearTimeout(timer); op.controller.signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, pollMs);
    op.controller.signal.addEventListener('abort', done, {once: true});
    if (op.controller.signal.aborted) done();
  });
  const assertState = (value, op) => {
    if (value?.job !== op.job) throw invalid();
    if (value.status === 'failed') throw Object.assign(failure(errorCode({code: value.code})), {diagnostics: value.diagnostics});
    return value;
  };
  const watch = op => {
    op.timer = setTimeout(async () => {
      if (!valid(op) || op.phase !== 'ready') return;
      try {
        const state = await host.status(op.job);
        if (!valid(op) || op.phase !== 'ready') return;
        assertState(state, op);
        if (state.status !== 'ready' || !sameSource(state.source, op.candidate.source)) throw invalid();
        watch(op);
      } catch (error) {
        if (valid(op) && op.phase === 'ready') await fail(op, failure('GITHUB_EXTENSION_SOURCE_EXPIRED'));
      }
    }, readyPollMs);
  };

  const connection = {
    async describe () {
      if (disposed || current || recoveryRequired || typeof host.environment !== 'function') return;
      publish({phase: 'checking'});
      try {
        const info = await host.environment();
        if (info?.formatVersion !== 1 || !['bundled', 'on-demand'].includes(info.kind) ||
            (info.kind === 'on-demand' && !['required', 'ready'].includes(info.state)) ||
            (info.kind === 'on-demand' && (!Number.isSafeInteger(info.toolDownloadBytes) || info.toolDownloadBytes < 0 ||
              info.toolDownloadBytes + info.additionalRuntimeDownloadBytes > 64 * 1024 * 1024)) ||
            !Number.isSafeInteger(info.payloadBytes) || info.payloadBytes < 1 || info.payloadBytes > 128 * 1024 * 1024 ||
            ['additionalRuntimeDownloadBytes', 'cacheBytes', 'temporaryDiskBytes'].some(name =>
              !Number.isSafeInteger(info[name]) || info[name] < 0)) throw invalid();
        environment = {payloadBytes: info.payloadBytes, additionalRuntimeDownloadBytes: info.additionalRuntimeDownloadBytes,
          cacheBytes: info.cacheBytes, temporaryDiskBytes: info.temporaryDiskBytes, kind: info.kind, state: info.state,
          ...(info.kind === 'on-demand' && {toolDownloadBytes: info.toolDownloadBytes})};
        if (!current && !recoveryRequired) publish({phase: 'idle'});
      } catch (error) {
        if (!current && !recoveryRequired) publish({phase: 'error', error: errorCode(error)});
      }
    },
    async clearTools () {
      if (disposed || current || recoveryRequired || typeof host.clearTools !== 'function') return;
      publish({phase: 'checking'});
      try { await host.clearTools(); await connection.describe(); }
      catch (error) { if (!disposed && !current) publish({phase: 'error', error: errorCode(error)}); }
    },
    async inspect (repository, ref) {
      if (disposed || current || recoveryRequired) return;
      let request;
      try { request = githubSourceRequest(repository, ref); }
      catch (error) { publish({phase: 'error', error: errorCode(error)}); return; }
      const authoring = getExtensionAuthoringHost(vm);
      if (typeof host?.begin !== 'function' || typeof authoring?.add !== 'function' ||
          typeof authoring?.onProjectReplacement !== 'function' || typeof authoring?.onDispose !== 'function') {
        publish({phase: 'error', error: 'GITHUB_EXTENSION_SOURCE_UNAVAILABLE'}); return;
      }
      const op = {controller: new AbortController(), authoring, phase: 'fetching'};
      current = op;
      const replacement = authoring.onProjectReplacement(() => { void connection.cancel('PROJECT_CHANGED'); });
      const disposal = authoring.onDispose(() => { void connection.cancel('GITHUB_EXTENSION_SOURCE_UNAVAILABLE'); });
      op.unsubscribe = () => { replacement(); disposal(); };
      publish({phase: 'fetching'});
      op.pending = (async () => {
        try {
          check(op);
          const started = await host.begin(request);
          if (typeof started?.job !== 'string' || !/^[a-f0-9-]{36}$/u.test(started.job)) throw invalid();
          op.job = started.job;
          check(op);
          let state = assertState(started, op);
          while (state.status === 'fetching') {
            await wait(op); check(op);
            state = assertState(await host.status(op.job), op); check(op);
          }
          if (state.status !== 'prepared' || !/^[a-z][a-z0-9]{0,63}$/iu.test(state.id) ||
              state.source?.repository !== request.repository || state.source.kind !== 'github' || !commit.test(state.source.commit)) throw invalid();
          const pinned = {id: state.id, source: {...state.source}};
          op.phase = 'building'; publish({phase: 'building', source: {...pinned.source}});
          const built = assertState(await host.build(op.job), op); check(op);
          if (built.status !== 'ready' || !sameSource(built.source, pinned.source)) throw invalid();
          const result = await host.result(op.job); check(op);
          op.candidate = await inspectResult(result, pinned, op.authoring.supportsSourceBuildRecords === true); check(op);
          if (environment?.kind === 'on-demand') environment = {...environment, state: 'ready', toolDownloadBytes: 0, additionalRuntimeDownloadBytes: 0,
            cacheBytes: op.candidate.measurements?.cacheBytes ?? environment.cacheBytes};
          op.phase = 'ready';
          const {bytes, build, ...candidate} = op.candidate;
          publish({phase: 'ready', candidate});
          watch(op);
        } catch (error) { await fail(op, error, error.diagnostics); }
      })();
      return op.pending;
    },
    async add () {
      const op = current;
      if (!op || op.phase !== 'ready' || !valid(op)) return;
      op.phase = 'adding'; clearTimeout(op.timer);
      const {bytes, build, ...candidate} = op.candidate;
      publish({phase: 'adding', candidate});
      op.pending = (async () => {
        try {
          const fresh = await inspectResult(await host.result(op.job), op.candidate, op.authoring.supportsSourceBuildRecords === true); check(op);
          if (fresh.sha256 !== op.candidate.sha256 || getExtensionAuthoringHost(vm) !== op.authoring ||
              Boolean(fresh.build) !== Boolean(op.candidate.build) ||
              fresh.build && receiptJSON(fresh.build.receipt) !== receiptJSON(op.candidate.build.receipt)) throw failure('PROJECT_CHANGED');
          await release(op); check(op);
          const url = `https://github.com/${fresh.source.repository}/tree/${fresh.source.commit}`;
          await op.authoring.add({id: fresh.id, execution: 'sandboxed', bytes: fresh.bytes,
            source: {type: 'embedded-file', url}, ...(fresh.build && {build: fresh.build})}, {signal: op.controller.signal, onPrepared: spec => {
              check(op);
              if (spec?.id !== fresh.id || spec.sha256 !== fresh.sha256 || spec.execution !== 'sandboxed' ||
                  spec.source?.type !== 'embedded-file' || spec.source.url !== url) throw invalid();
              if (fresh.build && (receiptJSON(spec.build?.receipt) !== receiptJSON(fresh.build.receipt) ||
                  !Array.isArray(spec.build?.artifacts) || spec.build.artifacts.length !== 4 || fresh.build.files.some(([file]) =>
                    spec.build.artifacts.find(item => item.file === file)?.sha256 !== fresh.build.receipt.outputs[file]))) throw invalid();
            }});
          if (current !== op) return;
          finish(op);
          publish({phase: 'added', added: {id: fresh.id, source: fresh.source}});
        } catch (error) { await fail(op, error); }
      })();
      return op.pending;
    },
    async cancel (reason) {
      const op = current;
      if (!op) { publish(recoveryRequired ? {phase: 'recovery', error: 'PROJECT_RECOVERY_REQUIRED'} : {phase: 'idle'}); return; }
      if (op.cancelling) return op.cancelling;
      op.cancellationError = reason;
      op.controller.abort(); clearTimeout(op.timer);
      publish({phase: 'cancelling'});
      op.cancelling = (async () => {
        // A begin reply carries the ownership ID even if cancellation preceded its arrival.
        if (op.job) await release(op);
        await op.pending;
        await release(op);
        if (current === op) { finish(op); publish(reason ? {phase: 'error', error: reason} : {phase: 'idle'}); }
      })();
      return op.cancelling;
    },
    dispose () { disposed = true; void connection.cancel(); }
  };
  return connection;
}
