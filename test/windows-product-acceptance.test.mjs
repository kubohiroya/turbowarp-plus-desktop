import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertWindowsProductAcceptance} from '../scripts/windows-product-acceptance.mjs';

test('NSIS acceptance rejects partial, skipped, stale, less isolated and oversized product results', () => {
  const proof = {formatVersion: 1, platform: 'win32', arch: 'x64', codeIdentity: 'code', runtimeSHA256: 'runtime', toolsSHA256: 'tools',
    nsisEligible: true, nativeTests: {passed: 7, failed: 0, skipped: 0}, asarTests: {passed: 7, failed: 0, skipped: 0},
    registry: {appContainer: 1, lpac: 1, capabilityCount: 0, onlyRegistryRead: 0,
      privateRead: 5, privateWrite: 5, persistentEnvironmentRead: 5}, networkPositiveOracle: true, isolatedConnections: 0,
    clearedAndRebuilt: true, modifiedHelperRejected: true, modifiedPolicyProbeRejected: true, runtimeTamperingRecovered: true, allFourGoldenOutputsMatch: true,
    runtimeBytes: 60 * 1024 * 1024, downloadBytes: 32 * 1024 * 1024, payloadBytes: 90 * 1024 * 1024};
  assertWindowsProductAcceptance(proof, 'code', 'runtime', 'tools');
  for (const change of [x => { x.nsisEligible = false; }, x => { x.nativeTests.failed = 1; },
    x => { x.asarTests.skipped = 1; }, x => { x.codeIdentity = 'old'; }, x => { x.runtimeSHA256 = 'old'; }, x => { x.toolsSHA256 = 'old'; },
    x => { x.registry.capabilityCount = 1; }, x => { x.registry.persistentEnvironmentRead = 0; },
    x => { x.isolatedConnections = 1; }, x => { x.modifiedHelperRejected = false; }, x => { x.modifiedPolicyProbeRejected = false; },
    x => { x.runtimeTamperingRecovered = false; }, x => { x.runtimeBytes = 64 * 1024 * 1024 + 1; },
    x => { x.downloadBytes = 64 * 1024 * 1024 + 1; }, x => { x.payloadBytes = 128 * 1024 * 1024 + 1; }]) {
    const invalid = structuredClone(proof); change(invalid);
    assert.throws(() => assertWindowsProductAcceptance(invalid, 'code', 'runtime', 'tools'));
  }
  assert.throws(() => assertWindowsProductAcceptance(null, 'code', 'runtime', 'tools'));
});
