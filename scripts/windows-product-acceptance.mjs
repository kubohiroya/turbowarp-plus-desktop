import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const inputs = ['src-main', 'src-preload', 'src-renderer', 'src-renderer-webpack', 'config', 'scripts', 'build',
  'test', '.github/workflows', 'package.json', 'package-lock.json', 'webpack.config.cjs'];
export function sourceCodeIdentity () {
  assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=normal', '--', ...inputs],
    {cwd: root, encoding: 'utf8'}), '', 'Acceptance requires clean committed product code');
  return createHash('sha256').update(execFileSync('git', ['ls-tree', '-r', '--full-tree', 'HEAD', '--', ...inputs], {cwd: root})).digest('hex');
}

export async function productToolsIdentity () {
  const hash = createHash('sha256');
  for (const name of ['descriptor.json', 'sandbox-lock.json', 'cache-lock.json', 'source-sandbox.exe',
    'source-cache-lock.exe', 'source-runtime-probe.exe']) {
    hash.update(name + '\0').update(createHash('sha256').update(
      await readFile(path.join(root, 'dist-standard-extension-tools/x64', name))).digest());
  }
  return hash.digest('hex');
}

export function assertWindowsProductAcceptance (proof, codeIdentity, runtimeSHA256, toolsSHA256) {
  assert.equal(proof?.formatVersion, 1); assert.equal(proof.platform, 'win32'); assert.equal(proof.arch, 'x64');
  assert.equal(proof.codeIdentity, codeIdentity); assert.equal(proof.runtimeSHA256, runtimeSHA256);
  assert.equal(proof.toolsSHA256, toolsSHA256); assert.equal(proof.nsisEligible, true); assert.equal(proof.nativeTests.passed, 7);
  assert.equal(proof.nativeTests.failed, 0); assert.equal(proof.nativeTests.skipped, 0);
  assert.equal(proof.asarTests.passed, 7); assert.equal(proof.asarTests.failed, 0); assert.equal(proof.asarTests.skipped, 0);
  assert.equal(proof.registry.appContainer, 1); assert.equal(proof.registry.lpac, 1); assert.equal(proof.registry.capabilityCount, 0);
  assert.equal(proof.registry.onlyRegistryRead, 0);
  for (const key of ['privateRead', 'privateWrite', 'persistentEnvironmentRead']) assert.ok([2, 3, 5].includes(proof.registry[key]));
  assert.equal(proof.networkPositiveOracle, true); assert.equal(proof.isolatedConnections, 0);
  assert.equal(proof.clearedAndRebuilt, true); assert.equal(proof.modifiedHelperRejected, true);
  assert.equal(proof.modifiedPolicyProbeRejected, true); assert.equal(proof.runtimeTamperingRecovered, true); assert.equal(proof.allFourGoldenOutputsMatch, true);
  assert.ok(Number.isSafeInteger(proof.runtimeBytes) && proof.runtimeBytes > 0 && proof.runtimeBytes <= 64 * 1024 * 1024);
  assert.ok(Number.isSafeInteger(proof.downloadBytes) && proof.downloadBytes > 0 && proof.downloadBytes <= 64 * 1024 * 1024);
  assert.ok(Number.isSafeInteger(proof.payloadBytes) && proof.payloadBytes > 0 && proof.payloadBytes <= 128 * 1024 * 1024);
}

export async function requireWindowsProductAcceptance () {
  const proof = JSON.parse(await readFile(path.join(root, 'dist/native-source-evidence/windows-product-acceptance.json'), 'utf8'));
  const runtime = await readFile(path.join(root, 'dist/offline-node-source/Release/node.exe'));
  assertWindowsProductAcceptance(proof, sourceCodeIdentity(), createHash('sha256').update(runtime).digest('hex'), await productToolsIdentity());
}
