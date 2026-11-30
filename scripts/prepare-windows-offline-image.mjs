import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {recipe} from './patch-windows-offline-runtime.mjs';

const root = path.resolve(import.meta.dirname, '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function prepareOfflineImage (original) {
  assert.ok(original.length >= 512); assert.equal(original.toString('ascii', 0, 2), 'MZ');
  const pe = original.readUInt32LE(0x3c), optional = pe + 24;
  assert.ok(pe >= 64 && optional + 240 <= original.length);
  assert.equal(original.readUInt32LE(pe), 0x4550); assert.equal(original.readUInt16LE(pe + 4), 0x8664);
  assert.equal(original.readUInt16LE(optional), 0x20b, 'Require PE32+ x64');
  assert.equal(original.readUInt32LE(optional + 112 + 4 * 8), 0, 'Never modify an Authenticode-signed image');
  assert.equal(original.readUInt32LE(optional + 112 + 4 * 8 + 4), 0);
  const field = optional + 68;
  assert.equal(original.readUInt16LE(field), 3, 'Require the original console image; reject repeated conversion');
  const binary = Buffer.from(original);
  // Keep the CRT entry point and every code/data byte. Avoid OS console initialization,
  // as for the CRT-free native probe. This standalone Node executable has no window UI.
  binary.writeUInt16LE(2, field);
  assert.ok(binary.subarray(0, field).equals(original.subarray(0, field)));
  assert.ok(binary.subarray(field + 2).equals(original.subarray(field + 2)));
  return {binary, evidence: {originalSHA256: sha256(original), runtimeSHA256: sha256(binary),
    bytes: binary.length, originalSubsystem: 3, subsystem: 2, fieldOffset: field,
    entryPointRVA: original.readUInt32LE(optional + 16), codeAndDataUnchanged: true,
    signed: false, capabilities: [], nsisEligible: false}};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reuse = process.argv.length === 5 && process.argv[3] === '--reuse-artifact';
  assert.ok(process.argv.length === 3 || reuse,
    'Usage: prepare-windows-offline-image.mjs <node.exe> [--reuse-artifact <fixed downloaded artifact root>]');
  const filename = path.resolve(process.argv[2]);
  const output = path.join(root, 'dist/native-source-evidence');
  let original;
  if (reuse) {
    const artifact = path.resolve(process.argv[4]);
    const previous = JSON.parse(await readFile(path.join(artifact, 'dist/native-source-evidence/windows-offline-build.json'), 'utf8'));
    const expected = JSON.parse(await readFile(path.join(output, 'windows-offline-build.json'), 'utf8'));
    assert.deepEqual(previous, expected, 'Reuse only the exact same fixed source and patches');
    original = await readFile(path.join(artifact, 'dist/offline-node-source/Release/node.exe'));
    assert.equal(original.length, recipe.reusableBuild.runtimeBytes);
    assert.equal(sha256(original), recipe.reusableBuild.runtimeSHA256, 'Reject any other runtime artifact');
    if (recipe.reusableBuild.preparedImage) {
      const previousImage = JSON.parse(await readFile(path.join(artifact, 'dist/native-source-evidence/windows-offline-image.json'), 'utf8'));
      assert.equal(previousImage.runtimeSHA256, sha256(original));
      assert.equal(previousImage.originalSHA256, recipe.reusableBuild.originalImageSHA256);
      // Authenticate the already prepared artifact and its original image. The
      // conversion below must reproduce exactly the same pinned bytes.
      const field = original.readUInt32LE(0x3c) + 24 + 68;
      assert.equal(original.readUInt16LE(field), 2);
      original = Buffer.from(original); original.writeUInt16LE(3, field);
      assert.equal(sha256(original), recipe.reusableBuild.originalImageSHA256);
    }
    await mkdir(path.dirname(filename), {recursive: true});
  } else original = await readFile(filename);
  const {binary, evidence} = prepareOfflineImage(original);
  assert.ok(binary.length <= 64 * 1024 * 1024, 'Runtime exceeds the unchanged 64 MiB per-file bound');
  await writeFile(filename, binary);
  await mkdir(output, {recursive: true});
  await writeFile(path.join(output, 'windows-offline-image.json'), JSON.stringify({
    ...evidence, ...(reuse && {reusedBuild: recipe.reusableBuild})
  }, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
}
