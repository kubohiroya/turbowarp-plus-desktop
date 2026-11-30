import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {sourceCodeIdentity, productToolsIdentity, assertWindowsProductAcceptance} from './windows-product-acceptance.mjs';

assert.equal(process.platform, 'win32'); assert.equal(process.arch, 'x64');
const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const output = path.join(root, 'dist/native-source-evidence');
const filename = path.join(output, 'windows-product-acceptance.json'); await rm(filename, {force: true});
const read = async name => JSON.parse(await readFile(path.join(output, name), 'utf8'));
const descriptor = JSON.parse(await readFile(path.join(root, 'dist-standard-extension-tools/x64/descriptor.json'), 'utf8'));
assert.ok(descriptor.lock.runtime, 'Prepare the verified runtime inside the product download descriptor');
const environment = {...process.env, TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD: '1'};
delete environment.NODE_TEST_CONTEXT;
execFileSync(process.execPath, ['scripts/verify-native-source-host.mjs'], {cwd: root, env: environment, stdio: 'inherit', timeout: 180_000});
const nativeTests = await read('native-summary.json');
const asarFile = path.join(output, 'windows-product-asar.json'); await rm(asarFile, {force: true});
execFileSync(process.execPath, ['--test', 'test/final-product-verification.test.mjs'], {cwd: root, stdio: 'inherit', timeout: 240_000,
  env: {...environment, TW_PLUS_FINAL_PRODUCT_TEST_ELECTRON: require('electron'), TW_PLUS_SOURCE_BUILD_PRODUCT_EVIDENCE: asarFile}});
const asar = await read('windows-product-asar.json');
const compiler = await read('native-compiler.json');
const registry = await read('native-registry.json');
const boundary = await read('native-boundary.json');
const runtime = descriptor.lock.files.find(item => item.file === descriptor.lock.runtime.file);
const proof = {formatVersion: 1, platform: process.platform, arch: process.arch,
  codeIdentity: sourceCodeIdentity(), toolsSHA256: await productToolsIdentity(), runtimeSHA256: runtime.sha256, runtimeBytes: runtime.size,
  nativeTests, asarTests: asar.nativeTests, registry: registry.operations,
  networkPositiveOracle: boundary.networkPositiveOracle, isolatedConnections: boundary.isolatedConnections,
  downloadBytes: descriptor.download.bytes, payloadBytes: descriptor.lock.bytes,
  clearedAndRebuilt: compiler.clearedAndRebuilt, runtimeTamperingRecovered: compiler.runtimeTamperingRecovered,
  modifiedHelperRejected: asar.modifiedHelperRejected, modifiedPolicyProbeRejected: asar.modifiedPolicyProbeRejected, allFourGoldenOutputsMatch: true,
  outputSHA256: asar.outputSHA256, nsisEligible: true, nsisStarted: false, productPath: 'app-owned descriptor/cache/builder and actual app.asar'};
assertWindowsProductAcceptance(proof, sourceCodeIdentity(), runtime.sha256, await productToolsIdentity());
await writeFile(filename, JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify(proof));
