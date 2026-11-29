const failure = () => Object.assign(new Error('GITHUB_EXTENSION_SOURCE_UNAVAILABLE'), {code: 'GITHUB_EXTENSION_SOURCE_UNAVAILABLE'});

// Source acquisition never borrows the account's GitHub credentials or follows redirects.
function createGitHubSourceFetch (fetchImpl = globalThis.fetch) {
  return async (reference, options = {}) => {
    let url;
    try { url = new URL(reference); } catch { throw failure(); }
    if (url.origin !== 'https://api.github.com' || url.username || url.password || !url.pathname.startsWith('/repos/')) throw failure();
    const response = await fetchImpl(url.href, {credentials: 'omit', redirect: 'error', signal: options.signal});
    if (response.status === 429 || response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
      throw Object.assign(new Error('GITHUB_EXTENSION_SOURCE_RATE_LIMIT'), {code: 'GITHUB_EXTENSION_SOURCE_RATE_LIMIT'});
    }
    return response;
  };
}

module.exports = {createGitHubSourceFetch};
