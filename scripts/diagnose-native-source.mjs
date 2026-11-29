import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

// This fixed CI canary contains no extension inputs and does not relax any worker restrictions.
assert.equal(process.platform, 'linux');
const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const output = path.join(root, 'dist/native-source-evidence'); await mkdir(output, {recursive: true});
const compiler = path.join(output, 'startup-canary'); await mkdir(compiler, {recursive: true});
const worker = path.join(compiler, 'worker.cjs');
await writeFile(worker, 'console.log(JSON.stringify({nativeStartup:true,arch:process.arch}));');
const helper = path.join(root, 'dist-standard-extension-tools', process.arch, 'source-sandbox');
const trace = path.join(output, 'startup.trace');
const tracer = '/usr/bin/strace';
const args = [helper, require('electron'), compiler, worker];
let result;
try {
  const stdout = execFileSync(existsSync(tracer) ? tracer : helper,
    existsSync(tracer) ? ['-f', '-s', '128', '-o', trace, '-e', 'trace=%file,%process,%memory,%network,prctl,seccomp', ...args] : args.slice(1),
    {env: {}, input: '[]', encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024});
  result = {success: true, stdout};
} catch (error) { result = {success: false, status: error.status, signal: error.signal, stderr: error.stderr?.slice(0, 4096)}; }
await writeFile(path.join(output, 'startup-diagnostic.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
if (existsSync(trace)) console.log((await readFile(trace, 'utf8')).split('\n').slice(-100).join('\n'));
