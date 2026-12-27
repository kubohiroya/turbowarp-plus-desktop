import {persistentFetch} from './lib.mjs';

// Build tools that are not ours download with the global fetch and stop at the first failure. Importing this module
// (or `node --import`) makes their downloads wait and try again as well.
globalThis.fetch = (url, opts) => persistentFetch(url, opts);
