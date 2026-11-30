import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
export const recipe = JSON.parse(await readFile(path.join(root, 'build/windows-offline-runtime.json'), 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Check every original file before producing any mutation. Unknown sources fail closed.
export function planOfflineRuntimePatch (originals) {
  for (const [file, expected] of Object.entries(recipe.sourceFiles)) {
    assert.ok(Buffer.isBuffer(originals[file]), 'Missing fixed upstream file: ' + file);
    assert.equal(sha256(originals[file]), expected, 'Unexpected upstream source: ' + file);
  }
  const winsock = originals['deps/uv/src/win/winsock.c'].toString();
  const start = winsock.indexOf('void uv__winsock_init(void) {');
  const end = winsock.indexOf('\nint uv__ntstatus_to_winsock_error(', start);
  assert.ok(start > 0 && end > start);
  const replacement = `void uv__winsock_init(void) {
  /* Offline compiler build: never initialize Winsock or its registry catalog.
   * This is not a security boundary. The launcher still requires zero-capability
   * LPAC, restricted inherited handles and a one-process Job Object. */
  uv_tcp_non_ifs_lsp_ipv4 = 1;
  uv_tcp_non_ifs_lsp_ipv6 = 1;
  if (uv_ip4_addr("0.0.0.0", 0, &uv_addr_ip4_any_)) abort();
  if (uv_ip6_addr("::", 0, &uv_addr_ip6_any_)) abort();
}
`;
  const node = originals['src/node.cc'].toString();
  const initialization = 'InitializeOncePerProcessInternal(\n          std::vector<std::string>(argv, argv + argc))';
  assert.equal(node.split(initialization).length, 2, 'Exactly one standalone Node entry point is required');
  const patched = {
    'deps/uv/src/win/winsock.c': Buffer.from(winsock.slice(0, start) + replacement + winsock.slice(end)),
    'src/node.cc': Buffer.from(node.replace(initialization,
      'InitializeOncePerProcessInternal(\n          std::vector<std::string>(argv, argv + argc),\n' +
      '          ProcessInitializationFlags::kNoStdioInitialization)'))
  };
  // Node 24 already requires Windows 10. Set the same floor before OpenSSL's
  // headers select their existing BCryptGenRandom entropy path. Keep its DRBG,
  // RAND status checks and Node's fatal CSPRNG checks intact.
  const entropyFile = 'deps/openssl/openssl/providers/implementations/rands/seeding/rand_win.c';
  const entropy = originals[entropyFile].toString();
  const include = '#include "internal/cryptlib.h"';
  assert.equal(entropy.split(include).length, 2);
  patched[entropyFile] = Buffer.from(entropy.replace(include,
    '#if defined(_WIN32_WINNT) && _WIN32_WINNT < 0x0A00\n#undef _WIN32_WINNT\n#endif\n' +
    '#ifndef _WIN32_WINNT\n#define _WIN32_WINNT 0x0A00\n#endif\n\n' + include));
  return {patched, evidence: {recipe: recipe.recipe, nodeVersion: recipe.nodeVersion, sourceCommit: recipe.sourceCommit,
    buildConfiguration: recipe.buildConfiguration,
    sourceFiles: recipe.sourceFiles, patchedFiles: Object.fromEntries(Object.entries(patched).map(([file, bytes]) => [file, sha256(bytes)])),
    capabilities: [], hostRegistryAclMutation: false, unrestrictedFallback: false}};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv.length, 3, 'Usage: patch-windows-offline-runtime.mjs <fixed clean Node checkout>');
  const source = path.resolve(process.argv[2]);
  const git = (...args) => execFileSync('git', args, {cwd: source, encoding: 'utf8'}).trim();
  assert.equal(git('rev-parse', 'HEAD'), recipe.sourceCommit, 'Build only the reviewed Node commit');
  assert.equal(git('status', '--porcelain', '--untracked-files=normal'), '', 'Preserve unexpected changes; use a clean source checkout');
  const originals = Object.fromEntries(await Promise.all(Object.keys(recipe.sourceFiles).map(async file =>
    [file, await readFile(path.join(source, file))])));
  const {patched, evidence} = planOfflineRuntimePatch(originals);
  for (const [file, bytes] of Object.entries(patched)) await writeFile(path.join(source, file), bytes);
  const output = path.join(root, 'dist/native-source-evidence'); await mkdir(output, {recursive: true});
  await writeFile(path.join(output, 'windows-offline-build.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
}
