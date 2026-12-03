import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile, execFileSync, spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp, mkdir, readFile, writeFile, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const root = fileURLToPath(new URL('..', import.meta.url));
const application = process.env.TW_PLUS_SOURCE_PRODUCT_APP;
const template = process.env.TW_PLUS_SOURCE_PRODUCT_TEMPLATE;
assert.equal(process.platform, 'darwin', 'This verification needs the supported macOS product runtime');
assert.ok(application?.endsWith('.app') && template, 'Set the trusted product .app and Template Git checkout');
const output = process.env.TW_PLUS_SOURCE_PRODUCT_EVIDENCE;
const stage = await mkdtemp(path.join(tmpdir(), 'tw-source-product-'));
const product = path.join(stage, 'product-root');
const runtime = path.join(stage, 'runtime', 'TurboWarp Plus Desktop.app');
const resources = path.join(runtime, 'Contents/Resources');
const sha = value => createHash('sha256').update(value).digest('hex');
const commit = '13ff059a303963e583ca1d7a7f06ca158d05ae71';
const git = (...args) => execFileSync('git', args, {cwd: template, maxBuffer: 8 * 1024 * 1024});
assert.equal(git('rev-parse', commit + '^{commit}').toString().trim(), commit);
const files = git('ls-tree', '-r', '--name-only', commit).toString().split('\n').filter(name =>
    ['package.json', 'extension-build.json', 'pnpm-lock.yaml'].includes(name) ||
    /^src\/(?:[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_. -]*\/)*[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_. -]*\.(?:ts|js|json)$/u.test(name));
assert.ok(files.length > 3 && files.length <= 128);
await writeFile(path.join(stage, 'template-source-commit.json'), JSON.stringify({
    source: {kind: 'github', repository: 'kubohiroya/turbowarp-extension-template', commit},
    files: files.map(name => [name, git('show', commit + ':' + name).toString('base64')])
}));
await cp(application, runtime, {recursive: true, dereference: false, verbatimSymlinks: true});
asar.extractAll(path.join(resources, 'app.asar'), product);
const buildInfo = JSON.parse(await readFile(path.join(product, 'dist-renderer-webpack/editor/plus-gui/build-info.json'), 'utf8'));
const pin = JSON.parse(await readFile(path.join(root, 'config/plus-renderer.json'), 'utf8')).editorRevision;
const oldEditor = process.env.TW_PLUS_SOURCE_PRODUCT_ALLOW_OLD_EDITOR;
if (oldEditor) {
    assert.match(oldEditor, /^[a-f0-9]{40}$/);
    assert.equal(process.env.TW_PLUS_SOURCE_PRODUCT_OVERLAY, '1', 'An intentional old product must record its overlays');
}
assert.equal(buildInfo.editorRevision, oldEditor ?? pin, 'The product must use the current pinned Editor');
const loader = buildInfo.familyNotices.packages.find(name => name.startsWith('@kubohiroya/turbowarp-extension-loader@'));
const expectedBuildRecords = loader?.endsWith('@0.18.0') || loader?.endsWith('@0.18.1') || loader?.endsWith('@0.18.2');
assert.ok(loader?.endsWith('@0.17.0') || expectedBuildRecords, 'Update the verifier for an unverified Loader contract');
const overlays = [];
for (const name of ['config/feature-flags.js', 'src-main/standard-extension-source-build.js',
    'src-main/standard-extension-payload.js', 'src-main/standard-extension-tool-cache.js', 'src-main/standard-extension-cache-lock.js',
    'src-main/github-extension-source-jobs.js', 'src-main/github-source-fetch.js', 'src-preload/editor.js']) {
    const current = await readFile(path.join(root, name));
    const previous = await readFile(path.join(product, name)).catch(error => {
        if (error.code === 'ENOENT' && process.env.TW_PLUS_SOURCE_PRODUCT_OVERLAY === '1') return Buffer.alloc(0);
        throw error;
    });
    if (sha(current) !== sha(previous)) {
        assert.equal(process.env.TW_PLUS_SOURCE_PRODUCT_OVERLAY, '1', 'Build a current product or explicitly record a source overlay');
        overlays.push({file: name, sha256: sha(current)});
        await writeFile(path.join(product, name), current);
    }
}
if (!overlays.length) assert.equal(buildInfo.desktopRevision,
    execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim(), 'The full product renderer must be built from this tree');
const entry = path.join(stage, 'headless-app');
await mkdir(entry);
await writeFile(path.join(entry, 'package.json'), JSON.stringify({name: 'source-build-headless-verification', version: '1.0.0', main: 'main.cjs'}));
await cp(path.join(root, 'test/fixtures/source-product-main.cjs'), path.join(entry, 'main.cjs'));
const zipModule = createRequire(path.join(root, 'package.json')).resolve('@turbowarp/jszip');
await writeFile(path.join(resources, 'source-verification-config.json'), JSON.stringify({stage, overlays, zipModule,
    toolAssets: path.join(root, 'dist-standard-extension-tool-assets'),
    liveGitHub: process.env.TW_PLUS_SOURCE_PRODUCT_LIVE_GITHUB === '1', expectedBuildRecords}));
await asar.createPackage(entry, path.join(resources, 'app.asar'));
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE'].filter(name => process.env[name] !== undefined)
    .map(name => [name, process.env[name]]));
const child = spawn(path.join(runtime, 'Contents/MacOS/TurboWarp Plus Desktop'), [], {env, stdio: ['ignore', 'pipe', 'pipe'], detached: true});
const memory = {intervalMs: 100, samples: 0, sampledPeakAggregateRSSBytes: 0,
    scope: 'Sum of RSS for the owned app and descendants; shared pages may be counted more than once'};
let sampling = false;
const sampleMemory = () => {
    if (sampling || !child.pid) return;
    sampling = true;
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,rss='], {maxBuffer: 4 * 1024 * 1024, timeout: 1000}, (error, stdout) => {
        sampling = false;
        if (error) return;
        const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
        const owned = new Set([child.pid]);
        let previous;
        do {
            previous = owned.size;
            for (const [pid, parent] of rows) if (owned.has(parent)) owned.add(pid);
        } while (previous !== owned.size);
        const bytes = rows.reduce((sum, [pid, _parent, rss]) => sum + (owned.has(pid) && Number.isFinite(rss) ? rss * 1024 : 0), 0);
        if (bytes > 0) { memory.samples++; memory.sampledPeakAggregateRSSBytes = Math.max(memory.sampledPeakAggregateRSSBytes, bytes); }
    });
};
const memoryTimer = setInterval(sampleMemory, memory.intervalMs);
sampleMemory();
const stop = () => { if (child.pid) try { process.kill(-child.pid, 'SIGTERM'); } catch { /* Already exited. */ } };
const interrupted = () => { stop(); process.exit(1); };
process.once('SIGTERM', interrupted);
process.once('SIGINT', interrupted);
const logs = [];
let logBytes = 0;
for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    logBytes += data.length;
    if (logBytes <= 1024 * 1024) logs.push(data);
});
const timer = setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* The process may have just exited. */ }
}, 180000);
let exit;
try {
    exit = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
} finally {
    clearTimeout(timer); clearInterval(memoryTimer); stop();
    process.removeListener('SIGTERM', interrupted);
    process.removeListener('SIGINT', interrupted);
}
await writeFile(path.join(stage, 'process.log'), Buffer.concat(logs));
const report = JSON.parse(await readFile(path.join(stage, 'product-probe.json'), 'utf8'));
const evidence = {buildInfo, overlays, requestedEditorRevision: pin, intentionallyOldEditor: Boolean(oldEditor),
    templateCommit: commit, templateInputFiles: files.length,
    templateInputAcquisition: report.sourceAcquisitionUsesPinnedGitFixture ? 'Git objects of the public immutable commit' : 'Live anonymous GitHub API',
    productRendererAndVM: true, visibleWindowsOrOSInput: false, memory, report};
if (output) { await mkdir(path.dirname(output), {recursive: true}); await writeFile(output, JSON.stringify(evidence, null, 2) + '\n'); }
console.log(JSON.stringify({passed: report.passed, exit, stage, reports: report.reports, overlays}));
assert.equal(exit, 0, report.error ?? 'Product verification failed');
assert.equal(report.passed, true);
assert.equal(report.noVisibleWindows, true);
assert.equal(report.sandboxEnabled, true);
assert.equal(report.contextIsolation, true);
