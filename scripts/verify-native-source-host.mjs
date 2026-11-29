import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {FuseState, FuseV1Options, getCurrentFuseWire} from '@electron/fuses';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const executable = process.env.TW_PLUS_SOURCE_BUILD_ELECTRON || require('electron');
assert.equal((await getCurrentFuseWire(executable))[FuseV1Options.RunAsNode], FuseState.ENABLE,
  'Refuse to launch a runtime which cannot guarantee headless Node mode');
const template = process.env.TW_PLUS_SOURCE_PRODUCT_TEMPLATE;
assert.ok(template, 'Set the fixed Template Git checkout');
const commit = '13ff059a303963e583ca1d7a7f06ca158d05ae71';
const git = (...args) => execFileSync('git', args, {cwd: template, maxBuffer: 8 * 1024 * 1024});
assert.equal(git('rev-parse', commit + '^{commit}').toString().trim(), commit);
const files = git('ls-tree', '-r', '--name-only', commit).toString().split('\n').filter(name =>
  ['package.json', 'extension-build.json', 'pnpm-lock.yaml'].includes(name) || /^src\/.*\.(?:ts|js|json)$/u.test(name));
const output = path.join(root, 'dist/native-source-evidence'); await mkdir(output, {recursive: true});
const fixture = path.join(output, 'template.json');
await writeFile(fixture, JSON.stringify({source: {kind: 'github', repository: 'kubohiroya/turbowarp-extension-template', commit},
  files: files.map(name => [name, git('show', commit + ':' + name).toString('base64')])}) + '\n');
const descriptor = JSON.parse(await readFile(path.join(root, 'dist-standard-extension-tools', process.arch, 'descriptor.json'), 'utf8'));
assert.equal(descriptor.lock.platform, process.platform); assert.equal(descriptor.lock.arch, process.arch);
execFileSync(process.execPath, ['--test', 'test/native-source-sandbox.test.js'], {cwd: root, stdio: 'inherit', timeout: 180_000,
  env: {...process.env, TW_PLUS_SOURCE_BUILD_ELECTRON: executable, TW_PLUS_SOURCE_BUILD_REQUIRED: '1',
    TW_PLUS_SOURCE_BUILD_TEMPLATE: fixture, TW_PLUS_SOURCE_BUILD_EVIDENCE: path.join(output, 'native')}});
