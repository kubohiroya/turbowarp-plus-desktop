const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const {createRequire} = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {setTimeout: delay} = require('node:timers/promises');
const {macosTestSkip} = require('./macos-test');

const repo = path.resolve(__dirname, '..');
// Git CLI must not refresh .git/index while the panel writes it: the panel would rightly report a change.
const gitEnv = {...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'};
const eventually = async (label, read, ms = 30000) => {
  const end = Date.now() + ms;
  let cause;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) { cause = error; }
    await delay(250);
  }
  throw new Error('Timed out: ' + label, {cause});
};

const skip = macosTestSkip('TW_PLUS_TEST_EDITOR_CHECKOUT');

// Exercise File System Access on inert test data, separate from the repository used by the panel.
async function checkGitAccess (page, worktree) {
  const fixture = path.join(worktree, 'permission-fixture');
  const protectedFiles = ['config', 'hooks/marker.txt', 'modules/marker.txt', 'objects/info/marker.txt'];
  const writable = ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'ORIG_HEAD', 'HEAD', 'index',
    'refs/heads/main', 'refs/tw-plus/rebase/test', 'objects/ab/test'];
  for (const name of protectedFiles) {
    const file = path.join(fixture, '.git', name);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, 'unchanged');
  }
  const results = await page.evaluate(async ({protectedFiles, writable}) => {
    const root = await (await window.showDirectoryPicker()).getDirectoryHandle('permission-fixture');
    const git = await root.getDirectoryHandle('.git');
    const results = {};
    for (const name of [...protectedFiles, ...writable]) {
      const parts = name.split('/');
      const filename = parts.pop();
      const create = writable.includes(name);
      let directory = git;
      for (const part of parts) directory = await directory.getDirectoryHandle(part, {create});
      const file = await directory.getFileHandle(filename, {create});
      if (!create) {
        // Only check whether a writer is granted. Never write to a protected entry.
        let stream;
        try {
          stream = await file.createWritable();
        } catch (error) {
          results[name] = error.name;
          continue;
        }
        await stream.abort();
        throw new Error('Unexpected writer for ' + name);
      } else {
        const stream = await file.createWritable();
        await stream.write('round trip');
        await stream.close();
        results[name] = await (await file.getFile()).text();
        await directory.removeEntry(filename);
      }
    }
    return results;
  }, {protectedFiles, writable});
  for (const name of protectedFiles) {
    assert.match(results[name], /^(NotAllowedError|SecurityError|AbortError)$/, name + ': ' + results[name]);
    assert.equal(await fs.readFile(path.join(fixture, '.git', name), 'utf8'), 'unchanged');
  }
  for (const name of writable) {
    assert.equal(results[name], 'round trip', name);
    await assert.rejects(fs.stat(path.join(fixture, '.git', name)), {code: 'ENOENT'});
  }
  await fs.rm(fixture, {recursive: true});
}

test('the Plus renderer protects Git metadata and can commit and switch branches', {skip, timeout: 180000}, async t => {
  const editor = process.env.TW_PLUS_TEST_EDITOR_CHECKOUT;
  const buildInfo = JSON.parse(await fs.readFile(path.join(repo, 'dist-renderer-webpack/editor/plus-gui/build-info.json'), 'utf8'));
  assert.equal(buildInfo.editorRevision, require('../config/plus-renderer.json').editorRevision,
    'Build the Plus renderer from the pinned Editor with npm run webpack:plus');
  t.diagnostic(`Editor ${buildInfo.editorRevision}, Workbench ${buildInfo.editorWorkbench?.version}`);
  const {_electron} = createRequire(path.join(editor, 'package.json'))('playwright');

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-local-git-'));
  const worktree = path.join(work, 'repo');
  const git = (...args) => execFileSync('git', args, {cwd: worktree, encoding: 'utf8', env: gitEnv}).replace(/\n$/, '');
  try {
    await fs.mkdir(worktree);
    git('init', '--quiet', '--initial-branch=main');
    git('config', 'user.name', 'Desktop Local Git');
    git('config', 'user.email', 'desktop-local-git@example.invalid');
    await fs.writeFile(path.join(worktree, 'README.md'), '# Local Git\n');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    const assetId = require('node:crypto').createHash('md5').update(svg).digest('hex');
    const costume = {name: 'test', assetId, dataFormat: 'svg', md5ext: assetId + '.svg', bitmapResolution: 1,
      rotationCenterX: 5, rotationCenterY: 5};
    await fs.mkdir(path.join(worktree, 'assets'));
    await fs.writeFile(path.join(worktree, 'assets', costume.md5ext), svg);
    await fs.writeFile(path.join(worktree, '.gitignore'), '.tw-plus/\n');
    await fs.writeFile(path.join(worktree, 'project.source.json'), JSON.stringify({
      targets: ['Stage', 'Cat'].map((name, i) => ({name, isStage: i === 0, variables: {}, lists: {}, broadcasts: {},
        blocks: {}, comments: {}, currentCostume: 0, costumes: [costume], sounds: [], volume: 100})),
      monitors: [], extensions: [], meta: {semver: '3.0.0'}
    }));
    await fs.writeFile(path.join(worktree, 'embedded-extensions.json'), JSON.stringify({formatVersion: 1, extensions: []}));
    await fs.writeFile(path.join(worktree, 'sb3-source.json'), JSON.stringify({
      formatVersion: 1, project: 'project.source.json', embeddedExtensions: 'embedded-extensions.json',
      assetsDirectory: 'assets', archiveEntries: ['project.json', costume.md5ext]
    }));
    git('add', '.');
    git('commit', '--quiet', '-m', 'Initial commit');
    const configBefore = await fs.readFile(path.join(worktree, '.git/config'));

    const app = await _electron.launch({
      executablePath: process.env.TW_PLUS_TEST_ELECTRON || require('electron'),
      cwd: repo,
      args: [path.join(__dirname, 'editor-popouts-app.js')],
      env: {
        ...process.env,
        TW_PLUS_DESKTOP_DATA_DIR: path.join(work, 'profile'),
        TW_PLUS_DESKTOP_RENDERER: '1',
        TW_PLUS_DESKTOP_PROJECT_ISOLATION: '0',
        TW_PLUS_DESKTOP_AI_AGENTS: '0',
        TW_PLUS_DESKTOP_MERGE_PLAN_MCP: '0',
        TW_PLUS_TEST_OFFLINE: '1',
        // Only exposes EditorPreload.localGit; nothing here connects to GitHub.
        TW_PLUS_DESKTOP_GIT_CLIENT_ID: 'Iv1_0000000000000000'
      }
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      // Hand the folder over as a drop does, through CDP only, and answer the directory picker with it.
      await page.addInitScript(() => {
        let directory;
        for (const type of ['dragenter', 'dragover', 'drop']) {
          window.addEventListener(type, async event => {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (type === 'drop') directory = await event.dataTransfer.items[0].getAsFileSystemHandle();
          }, {capture: true});
        }
        Object.defineProperty(window, 'showDirectoryPicker', {configurable: true, value: async () => directory});
        Object.defineProperty(window, 'localGitTestReady', {configurable: true, get: () => directory?.kind === 'directory'});
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true});
      // Keep the File label and the Git panel visible on small CI displays.
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
      });
      // The folder service captures the picker on startup.
      await page.reload();
      await page.waitForFunction(() => Boolean(window.vm?.runtime.getTargetForStage()), null, {timeout: 90000});
      assert.equal(await page.evaluate(() => Boolean(window.EditorPreload?.localGit)), true, 'localGit is not exposed');

      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await cdp.send('Input.dispatchDragEvent', {type, x: 200, y: 200, data: {items: [], files: [worktree], dragOperationsMask: 1}});
      }
      await page.waitForFunction(() => window.localGitTestReady);
      assert.equal(await page.evaluate(async () => (await window.showDirectoryPicker()).requestPermission({mode: 'readwrite'})), 'granted');

      assert.equal(await page.evaluate(() => location.origin), 'tw-editor://.');
      const version = await app.evaluate(() => process.versions.electron);
      assert.equal(version, buildInfo.electronVersion);
      assert.equal(version, require('../package-lock.json').packages['node_modules/electron'].version);
      assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
      await checkGitAccess(page, worktree);
      t.diagnostic(`Git file permissions verified on Electron ${version}`);

      const panel = page.locator('.twgit-panel');
      const button = name => panel.getByRole('button', {name});
      await page.getByText(/^(File|ファイル)$/).click();
      await page.getByRole('button', {name: /^(Open from Another Location|別の場所から開く)$/}).click();
      await page.getByRole('button', {name: /^(Open Folder…|フォルダを開く…)$/}).click();
      const branch = page.locator('.twgit-branch-button');
      await branch.waitFor();
      await page.getByRole('tab', {name: /^(Local Git|ローカル Git)$/}).click();

      // The current panel selects files first, then updates the index as part of the commit.
      await fs.appendFile(path.join(worktree, 'README.md'), '\nWritten from the Desktop panel.\n');
      await button(/^(Refresh local status|ローカル状態を更新)$/).click();
      const commitStep = button(/^(Commit|コミット)$/);
      if (await commitStep.getAttribute('aria-expanded') !== 'true') await commitStep.click();
      const readme = panel.getByRole('checkbox', {name: /README\.md$/});
      await readme.check();
      assert.equal(await readme.isChecked(), true);

      await panel.getByLabel(/^(Commit message|コミットメッセージ)$/).fill('Record from Desktop');
      await button(/^(Run commit|コミットの実行)$/).click();
      await eventually('commit', () => git('log', '-1', '--format=%s|%an|%ae') ===
        'Record from Desktop|Desktop Local Git|desktop-local-git@example.invalid');
      assert.equal(git('status', '--porcelain'), '');
      assert.match(git('show', 'HEAD:README.md'), /Written from the Desktop panel\./);

      // A branch made and switched to from the panel.
      await branch.click();
      const newBranch = page.getByRole('menuitem', {name: /^(New Branch…|新しいブランチ…)$/});
      const form = page.locator('.twgit-branch-popup[role="dialog"]');
      // The panel can read the repository twice after a commit. The menu item is enabled for a moment in between,
      // and a click that arrives once it is disabled again does nothing.
      for (const deadline = Date.now() + 20000; !await form.isVisible();) {
        assert.ok(Date.now() < deadline, 'The form for a new branch must open');
        await newBranch.click({timeout: 1000}).catch(() => {});
      }
      await form.getByLabel(/^\s*(New branch name|新しいブランチの名前)\s*$/).fill('desktop-branch');
      const switchAfter = form.getByLabel(/^\s*(Switch to it|作ったら切り替える)\s*$/);
      if (!await switchAfter.isChecked()) await switchAfter.check();
      await form.getByRole('button', {name: /^(Create Branch|ブランチを作る)$/}).click();
      await eventually('branch switch', () => git('branch', '--show-current') === 'desktop-branch');
      // HEAD moves before the panel has read the repository again. Changing refs or the config from outside during
      // that read is reported as an error, and the form stays open over the panel.
      await form.waitFor({state: 'hidden'});
      assert.equal(git('rev-parse', 'desktop-branch'), git('rev-parse', 'main'));
      assert.equal(git('status', '--porcelain'), '');

      git('fsck', '--no-progress', '--strict');
      assert.deepEqual(await fs.readFile(path.join(worktree, '.git/config')), configBefore, '.git/config changed');

      // The GitHub pages of the project open in the default browser, not in a Desktop window.
      git('remote', 'add', 'origin', 'https://github.com/example/desktop-links.git');
      git('update-ref', 'refs/remotes/origin/desktop-branch', 'HEAD');
      git('config', 'branch.desktop-branch.remote', 'origin');
      git('config', 'branch.desktop-branch.merge', 'refs/heads/desktop-branch');
      await button(/^(Refresh local status|ローカル状態を更新)$/).click();
      await app.evaluate(({shell}) => {
        global.openedLinks = [];
        shell.openExternal = async url => { global.openedLinks.push(url); };
      });
      await page.getByText(/^(File|ファイル)$/).click();
      await page.getByRole('button', {name: /^(Export and Publish|書き出し・公開)$/}).click();
      await page.getByRole('button', {name: /^(Open GitHub pages…|GitHub のページを開く…)$/}).click();
      const links = page.getByRole('dialog', {name: /^(Open GitHub pages|GitHub のページを開く)$/});
      const repository = 'https://github.com/example/desktop-links';
      const pages = [repository, repository + '/issues', repository + '/compare/desktop-branch?expand=1',
        repository + '/releases', repository + '/settings/pages', repository + '/wiki', repository + '/settings'];
      for (const url of pages) await links.locator(`a[href="${url}"]`).waitFor();
      const windows = await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length);
      for (const url of pages) await links.locator(`a[href="${url}"]`).click();
      await eventually('external links', async () => (await app.evaluate(() => global.openedLinks)).length === pages.length);
      assert.deepEqual(await app.evaluate(() => global.openedLinks), pages);
      assert.equal(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length), windows);
      if (process.env.TW_PLUS_TEST_SCREENSHOT) await page.screenshot({path: process.env.TW_PLUS_TEST_SCREENSHOT});
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
    }
  } finally {
    await fs.rm(work, {recursive: true, force: true});
  }
});
