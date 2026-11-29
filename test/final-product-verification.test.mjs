import assert from 'node:assert/strict';
import {mkdtemp, mkdir, cp, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import asar from '@electron/asar';
import {verifyExtractedProduct} from '../scripts/verify-development-artifact.mjs';

const root = path.resolve(import.meta.dirname, '..');
const executable = process.env.TW_PLUS_FINAL_PRODUCT_TEST_ELECTRON;

test('the extracted ASAR code compiles with the actual runtime and rejects a modified final helper',
  {skip: !executable, timeout: 180_000}, async t => {
    const stage = await mkdtemp(path.join(tmpdir(), 'tw-final-product-regression-'));
    t.after(() => rm(stage, {recursive: true, force: true}));
    const source = path.join(stage, 'source'), resources = path.join(stage, 'resources');
    await mkdir(resources, {recursive: true});
    await cp(path.join(root, 'src-main'), path.join(source, 'src-main'), {recursive: true});
    const renderer = path.join(source, 'dist-renderer-webpack/editor/plus-gui');
    await mkdir(renderer, {recursive: true});
    const expectedBuildInfo = {fixture: 'final-product-ASAR-regression'};
    await writeFile(path.join(renderer, 'build-info.json'), JSON.stringify(expectedBuildInfo));
    await asar.createPackage(source, path.join(resources, 'app.asar'));
    await cp(path.join(root, 'dist-standard-extension-tools'), path.join(resources, 'standard-extension-tools'), {recursive: true});
    const result = await verifyExtractedProduct({executable, resources, expectedBuildInfo});
    assert.equal(result.applicationCode, 'extracted app.asar');
    assert.equal(result.nativeTests.failed, 0); assert.equal(result.nativeTests.skipped, 0);
    assert.equal(result.clearedAndRebuilt, true);
    const lock = JSON.parse(await readFile(path.join(resources, 'standard-extension-tools', process.arch, 'sandbox-lock.json')));
    await writeFile(path.join(resources, 'standard-extension-tools', process.arch, lock.file), 'altered after packaging');
    await assert.rejects(verifyExtractedProduct({executable, resources, expectedBuildInfo}), /final helper differs/u);
    await writeFile(path.join(stage, 'regression-evidence.json'), JSON.stringify(result));
  });
