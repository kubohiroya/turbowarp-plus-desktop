const path = require('node:path');
const {createEncryptedGitJournal} = require('./repository-creation-journal');
const {parseRemote} = require('./git-proxy');
const {GitServiceError} = require('./github-auth');

const featureNames = new Set(['pulls-read', 'pulls-write', 'issues-read', 'issues-write', 'checks-read', 'merge', 'stacks']);
const jobIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const canonicalRemote = url => {
  const {owner, repo} = parseRemote(url);
  return `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}.git`;
};
const badRequest = () => new GitServiceError(400, 'BAD_REQUEST');
const denied = () => new GitServiceError(403, 'FORBIDDEN');

function loadPublicationContract (developmentDirectory, packaged) {
  const override = packaged ? undefined : developmentDirectory;
  if (override && !path.isAbsolute(override)) return null;
  try {
    const {createPullRequestQueue, validatePublicationIntent, samePublicationStackParent} = require(override ?
      path.join(override, 'pull-request-queue.js') : '@kubohiroya/turbowarp-plus-editor-git/pull-request-queue');
    const {createGitHubPublicationHost} = require(override ?
      path.join(override, 'github-publication-host.js') : '@kubohiroya/turbowarp-plus-editor-git/github-publication-host');
    if ([createPullRequestQueue, validatePublicationIntent, createGitHubPublicationHost].every(fn => typeof fn === 'function')) {
      return {createPullRequestQueue, validatePublicationIntent, createGitHubPublicationHost, samePublicationStackParent};
    }
  } catch {
    return null;
  }
  return null;
}

function publicationCapabilities (configured) {
  if (typeof configured !== 'string' || !configured) return null;
  const values = configured.split(',');
  const enabled = new Set(values);
  if (enabled.size !== values.length || values.some(value => !featureNames.has(value)) ||
      !enabled.has('pulls-read') || !enabled.has('pulls-write')) return null;
  return Object.freeze(values);
}

function createPublicationJournal ({clientId, ...options}) {
  // These maps live in the main process and are shared by all windows of this app instance.
  const memory = new Map();
  const encrypted = new Map();
  const disk = createEncryptedGitJournal({...options, folder: 'github-publication', identity: clientId,
    validKey: key => key.length <= 512,
    maxRecordBytes: 512 * 1024,
    encode: (record, key) => ({version: 1, clientId, key, record}),
    decode (value, key) {
      if (value?.version !== 1 || value.clientId !== clientId || value.key !== key ||
          typeof value.record?.login !== 'string' || !jobIdPattern.test(value.record?.job?.intent?.id ?? '')) {
        throw new Error('Invalid publication record');
      }
      return value.record;
    }
  });
  return {
    exclusive: disk.exclusive,
    async read (key, login, requestRestore) {
      if (memory.has(key)) return {...structuredClone(memory.get(key)), storage: 'memory'};
      if (encrypted.has(key) && encrypted.get(key) !== login) throw denied();
      if (!encrypted.has(key)) {
        // Probe only file metadata. Never treat a locked or unreadable job as a fresh publication.
        if (!await disk.has(key)) return null;
        if (await requestRestore?.() !== true) throw new GitServiceError(403, 'RESTORE_DECLINED');
      }
      const record = await disk.read(key);
      if (!record) throw new GitServiceError(503, 'STORAGE_FAILURE');
      if (record.login !== login) throw denied();
      encrypted.set(key, login);
      return {...record, storage: 'encrypted'};
    },
    async write (key, record, storage) {
      if (encrypted.has(key) || storage === 'encrypted') {
        await disk.write(key, record);
        encrypted.set(key, record.login);
      } else {
        memory.set(key, structuredClone(record));
      }
    }
  };
}

function requiredCapabilities (intent) {
  const needed = ['pulls-read', 'pulls-write'];
  if (intent.stackParent) needed.push('stacks');
  if (intent.goal === 'merge') needed.push('checks-read', 'merge');
  if (intent.issue) {
    needed.push('issues-read');
    if (intent.issue.closeAfterMerge || !('number' in intent.issue)) needed.push('issues-write');
    if (intent.issue.closeAfterMerge && intent.goal === 'pr') needed.push('checks-read');
  }
  return needed;
}

function validateTarget (value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' ||
      !jobIdPattern.test(value.id) || !Number.isSafeInteger(value.repositoryId) || value.repositoryId < 1) throw badRequest();
  return {remote: canonicalRemote(value.remote), repositoryId: value.repositoryId, id: value.id};
}

/** Keeps the approved intent and repository grant in the privileged process. */
function createDesktopPublication ({contract, journal, capabilities, authorize, confirm, confirmRestore, request = fetch}) {
  const enabled = new Set(capabilities);
  if (typeof contract?.samePublicationStackParent !== 'function') enabled.delete('stacks');
  async function context ({remote, repositoryId}) {
    const authorized = await authorize(remote, repositoryId);
    if (!authorized?.signal || authorized.repositoryId !== repositoryId ||
        typeof authorized.account?.login !== 'string' || !authorized.account.login) throw denied();
    authorized.signal.throwIfAborted();
    const login = authorized.account.login.toLowerCase();
    let storage = 'memory';
    const queueJournal = {
      exclusive: (key, action) => journal.exclusive(key, action),
      async get (key) {
        const record = await journal.read(key, login, async () => {
          const restore = await confirmRestore?.(remote, login, authorized.signal);
          authorized.signal.throwIfAborted();
          return restore;
        });
        if (!record) return undefined;
        if (record.login !== login) throw denied();
        storage = record.storage;
        return record.job;
      },
      put: (key, job) => journal.write(key, {login, job}, storage)
    };
    let awaitingPush = false;
    const port = contract.createGitHubPublicationHost({remote, repositoryId, fetch: request, signal: authorized.signal,
      async grant (capability) {
        if (!enabled.has(capability)) return null;
        const current = await authorize(remote, repositoryId);
        authorized.signal.throwIfAborted();
        return current?.account?.login?.toLowerCase() === login && current.repositoryId === repositoryId ? current : null;
      },
      async pushCommit () {
        // A privileged IPC handler has no renderer working-tree access. Check the immutable ref on GitHub.
        awaitingPush = true;
        throw new Error('Publication ref has not been pushed');
      }
    });
    const queue = contract.createPullRequestQueue({journal: queueJournal, repository: {remote, id: repositoryId}, port});
    return {queue, port, authorized, awaitingPush: () => awaitingPush,
      describe: job => job ? {...job, storage} : null,
      persist: () => { storage = 'encrypted'; }};
  }

  return {
    capabilities: () => [...enabled],
    async repository (remote) {
      const authorized = await authorize(canonicalRemote(remote));
      if (!authorized?.signal || !Number.isSafeInteger(authorized.repositoryId) || authorized.repositoryId < 1) throw denied();
      authorized.signal.throwIfAborted();
      return {repositoryId: authorized.repositoryId, storageChoice: true};
    },
    async stackParent (remote, number) {
      if (!enabled.has('stacks')) throw denied();
      if (!Number.isSafeInteger(number) || number < 1) throw badRequest();
      remote = canonicalRemote(remote);
      const authorized = await authorize(remote);
      const {port} = await context({remote, repositoryId: authorized?.repositoryId});
      return await port.stackParent?.(number) ?? null;
    },
    async enqueue (value) {
      if (value?.stackParent !== undefined && !enabled.has('stacks')) throw denied();
      let intent;
      try {
        intent = contract.validatePublicationIntent(value);
      } catch {
        throw badRequest();
      }
      const target = validateTarget(intent);
      intent = {...intent, remote: target.remote};
      if (requiredCapabilities(intent).some(capability => !enabled.has(capability))) throw denied();
      const {queue, port, authorized, describe, persist} = await context(target);
      const key = `confirm:${target.repositoryId}:${target.remote}:${target.id}`;
      return journal.exclusive(key, async () => {
        authorized.signal.throwIfAborted();
        const existing = await queue.get(intent.id);
        if (existing) {
          if (JSON.stringify(existing.intent) !== JSON.stringify(intent)) throw new GitServiceError(409, 'PUBLICATION_CHANGED');
          return describe(existing);
        }
        if (intent.stackParent && !contract.samePublicationStackParent(
          await port.stackParent(intent.stackParent.number), intent.stackParent
        )) throw new GitServiceError(409, 'PUBLICATION_CHANGED');
        // Only the native approval can select persistence. Renderer fields never select a storage mode.
        const choice = await confirm(intent, authorized.account.login, authorized.signal);
        authorized.signal.throwIfAborted();
        if (choice !== true && choice !== 'encrypted') return null;
        if (choice === 'encrypted') persist();
        return describe(await queue.enqueue(intent));
      });
    },
    async get (value) {
      const target = validateTarget(value);
      const {queue, describe} = await context(target);
      return describe(await queue.get(target.id));
    },
    async advance (value) {
      const target = validateTarget(value);
      if (value.retryRejectedMerge !== undefined && typeof value.retryRejectedMerge !== 'boolean') throw badRequest();
      const {queue, authorized, awaitingPush, describe} = await context(target);
      const approved = await queue.get(target.id);
      if (!approved) throw new GitServiceError(404, 'PUBLICATION_NOT_FOUND');
      if (requiredCapabilities(approved.intent).some(capability => !enabled.has(capability))) throw denied();
      const updated = describe(await queue.advance(target.id, {retryRejectedMerge: value.retryRejectedMerge === true}));
      if (!awaitingPush()) return updated;
      authorized.signal.throwIfAborted();
      if (!/^[a-f0-9]{64}$/u.test(authorized.pushSessionId ?? '')) throw denied();
      return {...updated, awaitingPush: true, pushAccount: authorized.account.login, pushSessionId: authorized.pushSessionId};
    }
  };
}

module.exports = {createDesktopPublication, createPublicationJournal, loadPublicationContract, publicationCapabilities};
