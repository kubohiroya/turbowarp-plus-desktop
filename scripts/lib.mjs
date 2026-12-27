import * as nodeCrypto from 'node:crypto';

/**
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
export const computeMD5 = (buffer) => nodeCrypto
  .createHash('md5')
  .update(new Uint8Array(buffer))
  .digest('hex');

/**
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
export const computeSHA256 = (buffer) => nodeCrypto
  .createHash('sha256')
  .update(new Uint8Array(buffer))
  .digest('hex');

// Held from the start, so a script can put persistentFetch in place of the global fetch.
const nativeFetch = globalThis.fetch;

/** How long to wait before each new attempt, in milliseconds. */
const RETRY_DELAYS = [2000, 5000, 15000, 30000];

const mayRecover = status => status >= 500 || status === 429 || status === 408;

/**
 * Fetches `url`, trying again after a while when the server or the network fails for a moment. Any other
 * unexpected status, such as 404, fails at once, and so does a request whose `signal` was aborted.
 * @param {string} url
 * @param {RequestInit} [opts]
 * @param {{fetch?: typeof fetch, wait?: (ms: number) => Promise<void>}} [host] For tests.
 * @returns {Promise<Response>}
 */
export const persistentFetch = async (url, opts, {
  fetch = nativeFetch,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) => {
  for (let attempt = 0; ; attempt++) {
    let error;
    try {
      const response = await fetch(url, opts);
      if (response.status === 200) return response;
      error = new Error(`HTTP ${response.status} fetching ${url}`);
      if (!mayRecover(response.status)) attempt = RETRY_DELAYS.length;
    } catch (cause) {
      error = new Error(`Could not fetch ${url}`, {cause});
    }
    if (attempt >= RETRY_DELAYS.length || opts?.signal?.aborted) throw error;
    console.warn(`${error.message}. Trying again in ${RETRY_DELAYS[attempt] / 1000} seconds...`);
    await wait(RETRY_DELAYS[attempt]);
    if (opts?.signal?.aborted) throw error;
  }
};
