const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const {createRequire} = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

const editor = process.env.TW_PLUS_TEST_EDITOR_CHECKOUT;
const fixture = process.env.TW_PLUS_TEST_SB3;
const headed = process.env.TW_PLUS_TEST_SHOW_WINDOWS === '1';
const offline = process.env.TW_PLUS_TEST_OFFLINE === '1';
const repo = path.resolve(__dirname, '..');
const kinds = ['backpack', 'stage', 'sprite-list', 'sprite-properties', 'code', 'palette', 'pair', 'variables', 'chat', 'problems', 'server-compiler'];
const layoutLabel = /^(Window layout|レイアウト変更)$/;
const openLabel = /^(Open in another window|別画面で開く)$/;
const flags = ['BACKPACK', 'STAGE', 'TARGET_PANELS', 'CODE'];

// The sprite properties and the code of a Desktop window have their undock buttons in the classic layout only.
const useClassicLayout = async page => {
  // A click before the editor has settled is lost.
  await page.locator('.blocklySvg').first().waitFor({state: 'visible'});
  await page.locator('[role="menuitemcheckbox"]').filter({hasText: /Enable new layout|新レイアウトを有効化/}).first().dispatchEvent('click');
  await page.getByRole('button', {name: /^(Disable|無効化する)$/}).dispatchEvent('click');
  await page.waitForFunction(() => new URLSearchParams(location.search).get('twPlusStandardLayout') === '0');
  await page.getByRole('tab', {name: /^(Code|コード)$/}).waitFor({state: 'visible'});
};
const showUndockButtons = async page => {
  await page.getByRole('button', {name: /Layout options|配置メニュー/}).dispatchEvent('click');
  const item = page.getByRole('menuitemcheckbox', {name: /Show undock buttons|アンドックボタンを表示/});
  if (await item.getAttribute('aria-checked') !== 'true') await item.dispatchEvent('click');
  else await page.keyboard.press('Escape');
};

const panelURL = 'tw-editor://./plus-gui/dockview-popout.html';
const openPanel = async (app, page) => {
  const press = target => headed ? target.click() : target.dispatchEvent('click');
  await page.getByRole('tabpanel', {name: 'Sprite1', exact: true}).locator('.blocklySvg').first().waitFor({state: 'visible'});
  await press(page.getByRole('button', {name: /^(Editor panel layout|編集パネルのレイアウト)$/}).first());
  const [panel] = await Promise.all([
    app.waitForEvent('window', {timeout: 15000}),
    press(page.getByRole('menuitem', {name: /^(Open panel in another window|パネルを別画面で開く)$/}))
  ]);
  await panel.waitForURL(panelURL);
  await panel.locator('.blocklySvg').first().waitFor({state: 'visible'});
  return panel;
};

const opens = (page, kind, url = 'about:blank') => page.evaluate(
  ({name, url}) => window.open(url, name) !== null,
  {name: `tw-plus-${kind}-${randomUUID()}`, url}
);

const verifyBackpackAbsent = async page => {
  await page.locator('.blocklySvg').first().waitFor({state: 'visible'});
  const buttons = page.getByRole('button', {name: /backpack|バックパック/i, includeHidden: true});
  const header = page.locator('[class*="backpack_backpack-header"]');
  const {width, height} = await page.evaluate(() => ({width: innerWidth, height: innerHeight}));
  await page.mouse.move(width / 2, height - 2);
  assert.equal(await buttons.count(), 0, 'Backpack controls must be absent at the bottom edge');
  assert.equal(await header.count(), 0, 'The Backpack header must be absent');
};

test('editor popouts require a reservation and isolate each child', {
  skip: process.platform !== 'darwin' || !editor || !fixture,
  timeout: headed ? 240000 : 180000
}, async t => {
  assert.ok(!offline || !headed, 'Offline verification uses the hidden test entry point');
  const editorRevision = process.env.E2E_EXPECT_SITE_REVISION;
  assert.match(editorRevision || '', /^[a-f0-9]{40}$/, 'Set E2E_EXPECT_SITE_REVISION to a full Editor SHA');
  const renderer = path.join(repo, 'dist-renderer-webpack/editor/plus-gui/build-info.json');
  let buildInfo;
  try {
    buildInfo = JSON.parse(await fs.readFile(renderer, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot verify Editor revision at ${renderer}: expected ${editorRevision}, actual unavailable`, {cause: error});
  }
  const evidence = `Editor revision at ${renderer}: expected ${editorRevision}, actual ${buildInfo?.editorRevision ?? 'missing'}`;
  assert.equal(buildInfo?.editorRevision, editorRevision, evidence);
  assert.equal(require('../config/plus-renderer.json').editorRevision, editorRevision,
    'Desktop renderer pin differs from the expected Editor revision');
  const checkoutRevision = execFileSync('git', ['-C', editor, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  assert.equal(checkoutRevision, editorRevision, 'Editor checkout differs from the expected Editor revision');
  t.diagnostic(evidence);
  const {_electron} = createRequire(path.join(editor, 'package.json'))('playwright');
  const executablePath = process.env.TW_PLUS_TEST_ELECTRON || require('electron');
  const launch = async (popout, verify, project = fixture, extraEnv = {}) => {
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-editor-popouts-'));
    try {
      const env = {
        ...process.env,
        TW_PLUS_DESKTOP_DATA_DIR: profile,
        TW_PLUS_DESKTOP_RENDERER: '1',
        TW_PLUS_DESKTOP_PROJECT_ISOLATION: '0',
        ...extraEnv
      };
      for (const flag of flags) {
        const key = `TW_PLUS_DESKTOP_${flag}_POPOUT`;
        if (popout) env[key] = '1';
        else delete env[key];
      }
      const entrypoint = headed ? path.join(repo, 'src-main/entrypoint.js') : path.join(__dirname, 'editor-popouts-app.js');
      const app = await _electron.launch({
        executablePath,
        cwd: repo,
        args: [entrypoint, project],
        env
      });
      try {
        const page = await app.firstWindow();
        page.setDefaultTimeout(8000);
        await page.waitForFunction(() => window.ReduxStore?.getState().scratchGui.vm.runtime.targets
          .some(target => target.getName() === 'Sprite1'));
        assert.equal(await app.evaluate(() => process.versions.electron), buildInfo.electronVersion);
        const servedRevision = await page.evaluate(async () => (await (await fetch('build-info.json')).json()).editorRevision);
        assert.equal(servedRevision, editorRevision);
        const window = await app.browserWindow(page);
        assert.equal(await window.evaluate(win => win.isVisible()), headed);
        if (!headed) assert.equal(await window.evaluate(win => win.isFocused()), false);
        if (offline) {
          const result = await app.evaluate(async ({session}) => {
            try {
              await session.defaultSession.fetch('https://offline-check.invalid/');
              return 'reachable';
            } catch (error) {
              return error.message;
            }
          });
          assert.match(result, /ERR_PROXY_CONNECTION_FAILED/);
        }
        await verify(app, page);
      } finally {
        if (headed) {
          // Closing would wait for an answer to the unsaved-changes prompt.
          const closed = app.waitForEvent('close');
          app.process().kill('SIGKILL');
          await closed;
        } else {
          await app.close();
        }
      }
    } finally {
      await fs.rm(profile, {recursive: true, force: true});
    }
  };

  await t.test('the default sprite list opens in one click and returns on native close', () => launch(false, async (app, page) => {
    await verifyBackpackAbsent(page);
    const pin = page.getByRole('button', {name: /^(Pin sprite list|スプライト一覧を固定表示)$/});
    await pin.waitFor({state: 'visible'});
    assert.equal(await pin.getAttribute('aria-pressed'), 'true');
    const backdrop = page.locator('[data-backdrop-placement] img').first();
    await backdrop.waitFor({state: 'visible'});
    await page.getByRole('button', {name: /^(Reveal sprite list|スプライト一覧を展開)$/}).waitFor({state: 'hidden'});
    for (const kind of kinds) assert.equal(await opens(page, kind), false);
    assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('sprite-properties', ticket), randomUUID()), false);
    assert.equal(app.windows().length, 1);

    const undock = page.getByRole('button', {name: /^(Undock sprite list|アンドック)$/, exact: true});
    const [list] = await Promise.all([
      app.waitForEvent('window', {timeout: 15000}),
      headed ? undock.click() : undock.dispatchEvent('click')
    ]);
    await list.waitForURL(/\/plus-gui\/sprite-list-popout\.html#[0-9a-f-]+$/);
    await list.locator('[data-backdrop-placement] img').first().waitFor({state: 'visible'});
    assert.equal(await backdrop.count(), 0);
    assert.equal(app.windows().length, 2);
    const child = await app.browserWindow(list);
    assert.equal(await child.evaluate(win => win.isVisible()), headed);
    await Promise.all([list.waitForEvent('close'), child.evaluate(win => win.close())]);
    await backdrop.waitFor({state: 'visible'});
    await undock.waitFor({state: 'visible'});
    assert.equal(app.windows().length, 1);
  }));

  await t.test('the default block palette window closes with the editor and adds blocks to the code', () => launch(false, async (app, page) => {
    const press = target => headed ? target.click() : target.dispatchEvent('click');
    const open = async () => {
      await page.locator('.blocklySvg').first().waitFor({state: 'visible'});
      await press(page.getByRole('button', {name: /^(Editor panel layout|編集パネルのレイアウト)$/}).first());
      const [palette] = await Promise.all([
        app.waitForEvent('window', {timeout: 15000}),
        press(page.getByRole('menuitem', {name: /^(Open block palette in another window|ブロックパレットを別画面で開く)$/}))
      ]);
      await palette.waitForURL(/\/plus-gui\/palette-popout\.html#[0-9a-f-]+$/);
      await palette.locator('button[data-category-id="motion"]').first().waitFor({state: 'visible'});
      return palette;
    };
    const first = await open();
    assert.equal(await (await app.browserWindow(first)).evaluate(win => win.isVisible()), headed);
    assert.equal(await first.evaluate(() => window.opener === null && typeof EditorPreload === 'undefined'), true);
    assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('palette', ticket), randomUUID()), false);
    await Promise.all([first.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);

    const palette = await open();
    const windows = palette.locator('[data-category-window]');
    assert.equal(await windows.count(), 0);
    await press(palette.locator('button[data-category-id="motion"]').first());
    const blocks = () => page.evaluate(() => window.ScratchBlocks.getMainWorkspace().getAllBlocks().length);
    const before = await blocks();
    await press(windows.locator('button[data-item]').first());
    await page.waitForFunction(count => window.ScratchBlocks.getMainWorkspace().getAllBlocks().length > count, before);
    const child = await app.browserWindow(palette);
    await Promise.all([palette.waitForEvent('close'), child.evaluate(win => win.close())]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('the default pair programming window returns to the drawer to choose a folder', () => launch(false, async (app, page) => {
    const press = target => headed ? target.click() : target.dispatchEvent('click');
    // Stand in for the native folder chooser, and record whether a click in the editor allows it.
    await page.addInitScript(() => {
      window.folderRequests = [];
      window.showDirectoryPicker = async () => {
        window.folderRequests.push(navigator.userActivation.isActive);
        throw new DOMException('Cancelled', 'AbortError');
      };
    });
    await page.reload();
    await page.locator('.blocklySvg').first().waitFor({state: 'visible'});
    const open = async () => {
      await page.getByText(/^(Panels|パネル)$/).first().click();
      await page.getByRole('button', {name: /^(Pair programming|ペアプログラミング)$/i}).click();
      const [pair] = await Promise.all([
        app.waitForEvent('window', {timeout: 15000}),
        press(page.getByRole('menuitemradio', {name: /^(Show in a separate window|別ウィンドウで表示)$/}))
      ]);
      await pair.waitForURL(/\/plus-gui\/pair-popout\.html#[0-9a-f-]+$/);
      return pair;
    };
    const folder = target => target.getByRole('button', {name: /^(Open project folder|作品フォルダーを開く)$/});
    const first = await open();
    await folder(first).waitFor({state: 'visible'});
    assert.equal(await first.evaluate(() => window.opener === null && typeof EditorPreload === 'undefined'), true);
    const child = await app.browserWindow(first);
    assert.equal(await child.evaluate(win => win.isVisible()), headed);
    await Promise.all([first.waitForEvent('close'), child.evaluate(win => win.close())]);

    const second = await open();
    // Playwright's own calls count as a click in the editor for five seconds.
    await new Promise(resolve => setTimeout(resolve, 5500));
    await Promise.all([second.waitForEvent('close'), folder(second).click()]);
    await folder(page).waitFor({state: 'visible'});
    assert.deepEqual(await page.evaluate(() => window.folderRequests), []);
    await folder(page).click();
    await page.waitForFunction(() => window.folderRequests.length === 1);
    assert.deepEqual(await page.evaluate(() => window.folderRequests), [true]);

    const third = await open();
    await Promise.all([third.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('the default variable list window follows the values of the project', () => launch(false, async (app, page) => {
    const press = target => headed ? target.click() : target.dispatchEvent('click');
    const open = async () => {
      await page.locator('.blocklySvg').first().waitFor({state: 'attached'});
      await page.getByText(/^(Panels|パネル)$/).first().click();
      await page.getByRole('button', {name: /^(Variable list|変数一覧)$/i}).click();
      const [variables] = await Promise.all([
        app.waitForEvent('window', {timeout: 15000}),
        press(page.getByRole('menuitemradio', {name: /^(Show in a separate window|別ウィンドウで表示)$/}))
      ]);
      await variables.waitForURL(/\/plus-gui\/variables-popout\.html#[0-9a-f-]+$/);
      await variables.locator('.tw-variable-panel').waitFor({state: 'visible'});
      return variables;
    };
    const first = await open();
    assert.equal(await (await app.browserWindow(first)).evaluate(win => win.isVisible()), headed);
    assert.equal(await first.evaluate(() => window.opener === null && typeof EditorPreload === 'undefined'), true);
    await Promise.all([first.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);

    await page.locator('.blocklySvg').first().waitFor({state: 'visible'});
    const set = (name, value) => page.evaluate(([name, value]) => {
      const {vm} = window.ReduxStore.getState().scratchGui;
      const target = vm.editingTarget;
      if (!target.variables[name]) target.createVariable(name, name, '');
      target.variables[name].value = value;
      vm.emitWorkspaceUpdate();
      vm.emitTargetsUpdate();
    }, [name, value]);
    await set('score', 12);
    await set('lives', 3);
    await page.getByRole('tab', {name: /^(Properties|プロパティ)$/}).first().click();
    const choose = name => page.locator('tr', {hasText: name}).locator('input[data-variable-panel]').click();
    // The panel remembers that it was in a window, so choosing a variable opens it there.
    const [variables] = await Promise.all([app.waitForEvent('window', {timeout: 15000}), choose('score')]);
    await variables.waitForURL(/\/plus-gui\/variables-popout\.html#[0-9a-f-]+$/);
    await choose('lives');
    const values = variables.locator('.tw-variable-panel__value');
    await variables.waitForFunction(() => document.querySelectorAll('.tw-variable-panel__value').length === 2);
    assert.deepEqual(await values.allTextContents(), ['12', '3']);
    await set('score', 34);
    await variables.waitForFunction(() => document.querySelector('.tw-variable-panel__value').textContent === '34');
    // Reordering and removing work in the window too.
    await variables.locator('.tw-variable-panel__row .tw-variable-panel__handle').first().press('ArrowDown');
    await variables.waitForFunction(() => document.querySelector('.tw-variable-panel__value').textContent === '3');
    await press(variables.getByRole('button', {name: /^(Remove lives from the panel|「lives」をパネルから外す)$/}));
    await variables.waitForFunction(() => document.querySelectorAll('.tw-variable-panel__value').length === 1);
    assert.deepEqual(await values.allTextContents(), ['34']);
    const child = await app.browserWindow(variables);
    await Promise.all([variables.waitForEvent('close'), child.evaluate(win => win.close())]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('the default errors and warnings window follows the project and shows the chosen block', () => launch(false, async (app, page) => {
    const open = async () => {
      await page.locator('.blocklySvg').first().waitFor({state: 'attached'});
      await page.getByText(/^(Panels|パネル)$/).first().click();
      await page.getByRole('button', {name: /^(Errors and warnings|エラー・警告)$/i}).click();
      const item = page.getByRole('menuitemradio', {name: /^(Show in a separate window|別ウィンドウで表示)$/});
      const [problems] = await Promise.all([
        app.waitForEvent('window', {timeout: 15000}),
        headed ? item.click() : item.dispatchEvent('click')
      ]);
      await problems.waitForURL(/\/plus-gui\/problems-popout\.html#[0-9a-f-]+$/);
      await problems.locator('.tw-problems').waitFor({state: 'visible'});
      return problems;
    };
    const first = await open();
    assert.equal(await (await app.browserWindow(first)).evaluate(win => win.isVisible()), headed);
    assert.equal(await first.evaluate(() => window.opener === null && typeof EditorPreload === 'undefined'), true);
    assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('problems', ticket), randomUUID()), false);
    await Promise.all([first.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);

    const problems = await open();
    const items = problems.locator('.tw-problems__item');
    assert.equal(await items.count(), 0);
    // Report a note on a block of Sprite1 the way an extension does, while the stage is being edited.
    await page.evaluate(() => {
      const {vm} = window.ReduxStore.getState().scratchGui;
      const sprite = vm.runtime.targets.find(target => target.getName() === 'Sprite1');
      const [blockId] = sprite.blocks.getScripts();
      vm.runtime[Symbol.for('@kubohiroya/turbowarp-compute/conversion-notes/v1')] = {
        notes: id => id === sprite.id ? [{blockId, message: 'Test note'}] : []
      };
      vm.setEditingTarget(vm.runtime.getTargetForStage().id);
      vm.runtime.emit('TW_PLUS_BLOCK_NOTES_CHANGED');
    });
    await items.filter({hasText: 'Test note'}).waitFor({state: 'visible'});
    assert.equal(await items.count(), 1);
    await items.click();
    await page.waitForFunction(() => window.ReduxStore.getState().scratchGui.vm.editingTarget.getName() === 'Sprite1');
    const child = await app.browserWindow(problems);
    await Promise.all([problems.waitForEvent('close'), child.evaluate(win => win.close())]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('only the chat window may write the clipboard, and none may read it', () => launch(false, async (app, page) => {
    for (const [kind, writes] of [['chat', true], ['variables', false]]) {
      const [child] = await Promise.all([
        app.waitForEvent('window', {timeout: 15000}),
        page.evaluate(([kind, ticket]) => EditorPreload.reservePopout(kind, ticket) &&
          window.open('about:blank', `tw-plus-${kind}-${ticket}`) !== null, [kind, randomUUID()])
      ]);
      await child.waitForURL(new RegExp(`/plus-gui/${kind}-popout\\.html#[0-9a-f-]+$`));
      const window = await app.browserWindow(child);
      // Ask the window itself, which leaves the clipboard of this Mac alone.
      assert.deepEqual(await window.evaluate(async (win, file) => {
        const AbstractWindow = process.getBuiltinModule('module').createRequire(file)('./abstract');
        const popout = AbstractWindow.getWindowByWebContents(win.webContents);
        return Promise.all(['clipboard-sanitized-write', 'clipboard-read', 'media']
          .map(permission => popout.handlePermissionRequest(permission, {})));
      }, path.join(repo, 'src-main/windows/editor.js')), [writes, false, false]);
      await Promise.all([child.waitForEvent('close'), window.evaluate(win => win.close())]);
    }
  }));

  await t.test('the default panel window shows the code, returns on native close and closes with the editor', () => launch(false, async (app, page) => {
    const open = () => openPanel(app, page);
    assert.deepEqual(await page.evaluate(([url, ticket]) => [
      window.open(`${url}?other`, 'panel') !== null,
      window.open(url, `tw-plus-stage-${ticket}`) !== null,
      EditorPreload.reservePopout('dockview', ticket)
    ], [panelURL, randomUUID()]), [false, false, false]);

    const first = await open();
    const child = await app.browserWindow(first);
    assert.deepEqual(await child.evaluate(window => {
      const {nodeIntegration, contextIsolation, sandbox, webSecurity} = window.webContents.getLastWebPreferences();
      return {nodeIntegration, contextIsolation, sandbox, webSecurity, visible: window.isVisible()};
    }), {nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, visible: headed});
    assert.deepEqual(await first.evaluate(() => [typeof window.require, typeof window.EditorPreload,
      window.open('about:blank') !== null]), ['undefined', 'undefined', false]);
    await first.getByRole('tab', {name: /^(Costumes|コスチューム画像)$/}).dispatchEvent('click');
    await first.getByRole('tab', {name: /^(Free layout|自由配置)$/}).dispatchEvent('click');
    await Promise.all([first.waitForEvent('close'), child.evaluate(win => win.close())]);

    // Leaving the page is refused, and the panel comes back.
    const second = await open();
    await Promise.all([second.waitForEvent('close'),
      second.evaluate(() => { location.href = 'tw-editor://./plus-gui/gui.html'; })]);

    const third = await open();
    await Promise.all([third.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('cancelling app quit keeps the panel in its original window', {skip: headed}, () => launch(false, async (app, page) => {
    const panel = await openPanel(app, page);
    await page.evaluate(() => {
      const {vm} = window.ReduxStore.getState().scratchGui;
      vm.renameSprite(vm.editingTarget.id, 'Edited');
    });
    await page.waitForFunction(() => window.ReduxStore.getState().scratchGui.projectChanged);
    await app.evaluate(({app, dialog}) => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Missing quit confirmation')), 8000);
      dialog.showMessageBoxSync = (_window, options) => {
        clearTimeout(timeout);
        // Discard the temporary edit when the test harness quits the app for cleanup.
        dialog.showMessageBoxSync = () => 1;
        resolve();
        return options.cancelId;
      };
      app.quit();
    }));
    assert.equal(app.windows().length, 2);
    assert.equal(await panel.locator('.blocklySvg').first().isVisible(), true);
    await panel.getByRole('tab', {name: /^(Costumes|コスチューム画像)$/}).dispatchEvent('click');
    const child = await app.browserWindow(panel);
    await Promise.all([panel.waitForEvent('close'), child.evaluate(win => win.close())]);
    await page.getByRole('tabpanel', {name: 'Edited', exact: true}).waitFor({state: 'visible'});
  }));

  await t.test('only the editor page itself opens panel windows, and they all close with it', () => launch(false, async (app, page) => {
    const panels = () => app.evaluate(({BrowserWindow}, url) => BrowserWindow.getAllWindows()
      .filter(window => window.webContents.getURL() === url).length, panelURL);
    const settle = async (count, message) => {
      const deadline = Date.now() + 5000;
      while (await panels() !== count || app.windows().length !== count + 1) {
        assert.ok(Date.now() < deadline, message);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    };
    // Count the windows that finish loading, so that one which closes late is not missed.
    await app.evaluate(({app}) => {
      globalThis.loadedPanels = 0;
      app.on('browser-window-created', (_event, window) =>
        window.webContents.once('did-finish-load', () => { globalThis.loadedPanels++; }));
    });
    await page.evaluate(() => {
      const other = document.createElement('iframe');
      other.src = 'data:text/html,<title>other origin</title>';
      const sandboxed = document.createElement('iframe');
      sandboxed.setAttribute('sandbox', 'allow-scripts allow-popups');
      sandboxed.srcdoc = '<title>sandboxed</title>';
      document.body.append(other, sandboxed);
    });
    for (const title of ['other origin', 'sandboxed']) {
      let frame;
      for (const deadline = Date.now() + 5000; !frame; await new Promise(resolve => setTimeout(resolve, 100))) {
        assert.ok(Date.now() < deadline, `The ${title} frame must load`);
        for (const item of page.frames().slice(1)) if (await item.title().catch(() => '') === title) frame = item;
      }
      assert.match(await frame.evaluate(() => {
        try { return typeof parent.EditorPreload; } catch (error) { return error.name; }
      }), /^SecurityError$/);
      const created = app.evaluate(({app}) => new Promise(resolve => {
        const timeout = setTimeout(() => resolve('denied'), 2000);
        app.once('browser-window-created', (_event, window) => window.once('closed', () => {
          clearTimeout(timeout);
          resolve('closed');
        }));
      }));
      await frame.evaluate(url => { window.open(url, 'panel-from-frame'); }, panelURL);
      assert.match(await created, /^(denied|closed)$/);
      await settle(0, `A panel window opened by the ${title} frame must close`);
    }
    assert.equal(await app.evaluate(() => globalThis.loadedPanels), 0);

    assert.deepEqual(await page.evaluate(url => [1, 2, 3].map(index => window.open(url, `panel-${index}`) !== null), panelURL),
      [true, true, true]);
    await settle(3, 'The editor can open several panel windows');
    assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('palette', ticket), randomUUID()), true);
    await page.reload();
    await settle(0, 'Every panel window must close with the editor');

    // A frame with another origin inside the panel window cannot reach the editor through its opener.
    const panel = await openPanel(app, page);
    await panel.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-popups');
      frame.srcdoc = '<title>inside the panel</title>';
      document.body.append(frame);
    });
    await panel.frameLocator('iframe[sandbox]').locator('body').waitFor({state: 'attached'});
    let inner;
    for (const item of panel.frames().slice(1)) if (await item.title() === 'inside the panel') inner = item;
    assert.ok(inner);
    assert.deepEqual(await inner.evaluate(url => {
      const read = action => { try { return typeof action(); } catch (error) { return error.name; } };
      return [typeof window.EditorPreload, read(() => parent.opener.EditorPreload), window.open(url) !== null];
    }, panelURL), ['undefined', 'SecurityError', false]);
  }));

  await t.test('the panel window can be turned off without affecting the other windows', () => launch(false, async (app, page) => {
    assert.equal(await page.evaluate(url => window.open(url, 'panel') !== null, panelURL), false);
    assert.equal(app.windows().length, 1);
    assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('palette', ticket), randomUUID()), true);
  }, fixture, {TW_PLUS_DESKTOP_PANEL_POPOUT: '0'}));

  await t.test('edits made in the panel window return to the editor and are saved', async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-editor-popouts-panel-'));
    const project = path.join(work, 'fixture.sb3');
    const Zip = require('adm-zip');
    const read = async () => JSON.parse(new Zip(await fs.readFile(project)).readAsText('project.json'))
      .targets.find(target => target.name === 'Sprite1');
    try {
      // The shared fixture has no sound. Give this copy a short silent one.
      const samples = 800;
      const wav = Buffer.alloc(44 + samples * 2);
      wav.write('RIFF', 0);
      wav.writeUInt32LE(36 + samples * 2, 4);
      wav.write('WAVEfmt ', 8);
      [[16, 16, 4], [1, 20, 2], [1, 22, 2], [8000, 24, 4], [16000, 28, 4], [2, 32, 2], [16, 34, 2]]
        .forEach(([value, offset, size]) => wav.writeUIntLE(value, offset, size));
      wav.write('data', 36);
      wav.writeUInt32LE(samples * 2, 40);
      const assetId = createHash('md5').update(wav).digest('hex');
      const zip = new Zip(await fs.readFile(fixture));
      const json = JSON.parse(zip.readAsText('project.json'));
      const sprite = json.targets.find(target => target.name === 'Sprite1');
      sprite.blocks = {};
      sprite.sounds = [{name: 'tone', assetId, dataFormat: 'wav', format: '', rate: 8000, sampleCount: samples, md5ext: `${assetId}.wav`}];
      zip.updateFile('project.json', Buffer.from(JSON.stringify(json)));
      zip.addFile(`${assetId}.wav`, wav);
      zip.writeZip(project);

      const state = page => page.evaluate(() => {
        const target = window.ReduxStore.getState().scratchGui.vm.runtime.targets.find(item => item.getName() === 'Sprite1');
        return {
          blocks: Object.values(target.blocks._blocks).filter(block => !block.shadow).map(block => block.opcode),
          costume: target.sprite.costumes[0].name,
          sound: target.sprite.sounds[0].name
        };
      });
      const expected = {blocks: ['motion_movesteps'], costume: 'Panel costume', sound: 'Panel sound'};
      await launch(false, async (app, page) => {
        const panel = await openPanel(app, page);
        await panel.locator('.scratchCategoryId-motion').click();
        const block = panel.locator('.blocklyDraggable:visible').first();
        // The block list slides into view. Wait until it has stopped before dragging from it.
        let from;
        for (let last; ; last = from) {
          from = await block.boundingBox();
          if (from && last && from.x === last.x && from.y === last.y && from.x >= 0) break;
          await panel.waitForTimeout(150);
        }
        // Synthetic input in the hidden window. The operating system's pointer does not move.
        await panel.mouse.move(from.x + 8, from.y + 8);
        await panel.mouse.down();
        await panel.mouse.move(from.x + 300, from.y + 60, {steps: 10});
        await panel.mouse.move(from.x + 450, from.y + 90, {steps: 10});
        await panel.mouse.up();
        await page.waitForFunction(() => window.ScratchBlocks.getMainWorkspace().getAllBlocks()
          .some(item => item.type === 'motion_movesteps'));

        const rename = async (tab, from, to) => {
          await panel.getByRole('tab', {name: tab}).dispatchEvent('click');
          const input = panel.locator(`input[type="text"][value="${from}"]:visible`).first();
          await input.waitFor({state: 'visible'});
          const field = await input.elementHandle();
          await field.fill(to);
          await field.press('Enter');
        };
        await rename(/^(Costumes|コスチューム画像)$/, sprite.costumes[0].name, expected.costume);
        await rename(/^(Sounds|音)$/, 'tone', expected.sound);
        assert.deepEqual(await state(page), expected);

        const child = await app.browserWindow(panel);
        await Promise.all([panel.waitForEvent('close'), child.evaluate(window => window.close())]);
        assert.deepEqual(await state(page), expected);
        // The panel is back in the editor and still edits the same project after its window has closed.
        await page.getByRole('tabpanel', {name: 'Sprite1', exact: true}).waitFor({state: 'visible'});
        await page.keyboard.press('Meta+s');
        const deadline = Date.now() + 10000;
        while ((await read()).sounds[0].name !== expected.sound) {
          assert.ok(Date.now() < deadline, 'The saved project must contain the edits from the panel window');
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        const saved = await read();
        assert.equal(saved.costumes[0].name, expected.costume);
        assert.ok(Object.values(saved.blocks).some(item => item.opcode === 'motion_movesteps'));
      }, project);
      await launch(false, async (_app, page) => assert.deepEqual(await state(page), expected), project);
    } finally {
      await fs.rm(work, {recursive: true, force: true});
    }
  });

  await t.test('opt-in popouts enforce reservations and child isolation', () => launch(true, async (app, page) => {
    await verifyBackpackAbsent(page);
    for (const kind of kinds) assert.equal(await opens(page, kind), false);
    assert.equal(await page.evaluate(() => EditorPreload.reservePopout('backpack', 'invalid')), false);
    const ticket = randomUUID();
    assert.deepEqual(await page.evaluate(value => [
      EditorPreload.reservePopout('unknown', value),
      EditorPreload.reservePopout('backpack', value),
      window.open('about:blank', 'tw-plus-stage-' + value) !== null,
      window.open('tw-editor://./plus-gui/backpack-popout.html', 'tw-plus-backpack-' + value) !== null
    ], ticket), [false, true, false, false]);
    await page.reload();
    const frameURL = 'data:text/html,isolated-frame';
    await page.evaluate(url => {
      const frame = document.createElement('iframe');
      frame.src = url;
      document.body.append(frame);
    }, frameURL);
    await page.frameLocator(`iframe[src="${frameURL}"]`).locator('body').waitFor();
    const frame = page.frames().find(item => item.url() === frameURL);
    assert.equal(await frame.evaluate(() => typeof window.EditorPreload), 'undefined');
    assert.equal(await opens(frame, 'backpack'), false);

    const button = (name, within = page) => within.getByRole('button', {name});
    const click = locator => locator.dispatchEvent('click');
    const press = (name, within = page) => click(button(name, within));
    const open = async (kind, action) => {
      t.diagnostic(`Opening ${kind}`);
      const [child] = await Promise.all([app.waitForEvent('window', {timeout: 15000}), action()]);
      await child.waitForURL(new RegExp(`/plus-gui/${kind}-popout\\.html#[0-9a-f-]+$`), {timeout: 12000});
      await child.waitForFunction(() => window.opener === null && document.querySelector('#mount')?.children.length);
      return child;
    };
    const focusWindow = async (target, browserWindow) => {
      await browserWindow.evaluate(window => {
        window.focus();
        window.webContents.focus();
      });
      await target.waitForFunction(() => document.hasFocus(), null, {polling: 100});
      assert.equal(await browserWindow.evaluate(window => window.isFocused()), true);
    };
    const verifyWindowControls = async (child, childWindow) => {
      await child.waitForFunction(() => document.hasFocus(), null, {polling: 100});
      assert.equal(await childWindow.evaluate(window => window.isFocused()), true);
      await focusWindow(page, await app.browserWindow(page));
      assert.equal(await childWindow.evaluate(window => window.isFocused()), false);
      await focusWindow(child, childWindow);

      const change = async (action, event, mode) => {
        await childWindow.evaluate((window, event) => {
          globalThis.popoutWindowState = new Promise(resolve => {
            const timeout = setTimeout(() => resolve(null), 4000);
            window.once(event, () => {
              clearTimeout(timeout);
              resolve([window.isMaximized(), window.isMinimized()]);
            });
          });
        }, event);
        await child.evaluate(action => TwPlusWindowControls.change(action), action);
        assert.deepEqual(await app.evaluate(() => globalThis.popoutWindowState),
          [mode === 'maximized', mode === 'minimized'], `Native state after ${event}`);
      };
      await change('maximize', 'maximize', 'maximized');
      await change('restore', 'unmaximize', 'normal');
      await change('minimize', 'minimize', 'minimized');
      await change('restore', 'restore', 'normal');
      assert.equal(await childWindow.evaluate(window => window.isVisible()), true);
    };
    const verifyChild = async (kind, child) => {
      assert.deepEqual(await child.evaluate(() => ({
        node: typeof window.require,
        process: typeof window.process,
        editor: typeof window.EditorPreload,
        ipc: typeof window.ipcRenderer,
        controls: Object.keys(window.TwPlusWindowControls).sort()
      })), {node: 'undefined', process: 'undefined', editor: 'undefined', ipc: 'undefined',
        controls: ['change', 'mode', 'onMode']});
      const childWindow = await app.browserWindow(child);
      assert.deepEqual(await childWindow.evaluate(window => {
        const {nodeIntegration, contextIsolation, sandbox, webSecurity} = window.webContents.getLastWebPreferences();
        return {nodeIntegration, contextIsolation, sandbox, webSecurity, visible: window.isVisible()};
      }), {
        nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, visible: headed
      });
      if (headed) {
        await verifyWindowControls(child, childWindow);
      } else {
        assert.equal(await childWindow.evaluate(window => window.isFocused()), false);
      }
      const ticket = new URL(child.url()).hash.slice(1);
      assert.equal(await page.evaluate(name => window.open('about:blank', name) !== null, `tw-plus-${kind}-${ticket}`), false);
      assert.equal(await child.evaluate(() => window.open('about:blank') !== null), false);
      assert.equal(await child.evaluate(() => TwPlusWindowControls.change('close')), undefined);
      assert.equal(await child.evaluate(() => TwPlusWindowControls.mode()), 'normal');
      await childWindow.evaluate(window => {
        globalThis.blockedChildNavigation = new Promise(resolve => {
          const timeout = setTimeout(() => resolve(false), 4000);
          window.webContents.once('will-navigate', event => {
            clearTimeout(timeout);
            resolve(event.defaultPrevented);
          });
        });
      });
      await child.evaluate(() => { location.href = 'tw-editor://./plus-gui/gui.html'; });
      assert.equal(await app.evaluate(() => globalThis.blockedChildNavigation), true);
    };

    await showUndockButtons(page);

    const stage = await open('stage', async () => {
      await press(/^(Run view opening options|実行画面の開き方)$/);
      await click(page.getByRole('menuitem', {name: /^(Show in a separate window|別ウィンドウで表示)$/}));
    });
    await verifyChild('stage', stage);
    await stage.close();

    const list = await open('sprite-list', () => press(/^(Undock sprite list|アンドック)$/));
    await verifyChild('sprite-list', list);
    await list.close();

    await useClassicLayout(page);
    await showUndockButtons(page);
    const properties = await open('sprite-properties', () => press(openLabel, page.locator('.tw-sprite-properties-selector')));
    await verifyChild('sprite-properties', properties);
    await properties.close();

    const child = await open('code', async () => {
      const tab = page.getByRole('tab', {name: /^(Code|コード)$/});
      await click(tab);
      await press(openLabel, page.locator('.tw-plus-sprite-tab-editor'));
    });
    await verifyChild('code', child);
    if (headed) {
      await focusWindow(child, await app.browserWindow(child));
      const duplicate = target => target.getByRole('menuitem', {
        name: /^(Open another view of this editor|この編集画面をもう一枚開く（別のビューを開く）)$/
      });
      await child.waitForFunction(() => Boolean(document.querySelector('#code-target')?.value));
      const target = await child.locator('#code-target').inputValue();
      const second = await open('code', async () => {
        await press(layoutLabel, child);
        assert.equal(await duplicate(child).isEnabled(), true);
        await click(duplicate(child));
      });
      assert.notEqual(second.url(), child.url());
      await second.waitForFunction(target => document.querySelector('#code-target')?.value === target, target);
      await verifyChild('code', second);
      await press(layoutLabel, second);
      assert.equal(await duplicate(second).isDisabled(), true);
      assert.equal(await page.evaluate(ticket => EditorPreload.reservePopout('code', ticket), randomUUID()), false);
      const dock = second.getByRole('menuitem', {name: /Return to the editor|元の画面に戻す/});
      await Promise.all([second.waitForEvent('close'), click(dock)]);
      await focusWindow(child, await app.browserWindow(child));
      await press(layoutLabel, child);
      assert.equal(await duplicate(child).isEnabled(), true);
    } else {
      assert.deepEqual(await page.evaluate(tickets => tickets.map(ticket => EditorPreload.reservePopout('code', ticket)),
        [randomUUID(), randomUUID()]), [true, false]);
    }
    await Promise.all([
      page.waitForEvent('framenavigated', frame => frame === page.mainFrame()),
      page.evaluate(() => history.pushState('modal-state', '', location.href))
    ]);
    assert.equal(await child.evaluate(() => Boolean(document.querySelector('#mount')?.children.length)), true);
    await Promise.all([child.waitForEvent('close'), page.reload()]);
    assert.equal(app.windows().length, 1);
  }));

  await t.test('saving collects an unfinished edit from the sprite properties window', async () => {
    // Save over a copy, so the shared fixture stays unchanged for the other cases.
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'tw-editor-popouts-save-'));
    const project = path.join(work, 'fixture.sb3');
    await fs.copyFile(fixture, project);
    const savedX = async () => {
      const zip = new (require('adm-zip'))(await fs.readFile(project));
      const json = JSON.parse(zip.readAsText('project.json'));
      return json.targets.find(target => target.name === 'Sprite1').x;
    };
    const initial = await savedX();
    const edited = initial === 123 ? 124 : 123;
    try {
      await launch(true, async (app, page) => {
        await useClassicLayout(page);
        await showUndockButtons(page);
        const [properties] = await Promise.all([app.waitForEvent('window', {timeout: 15000}),
          page.locator('.tw-sprite-properties-selector').getByRole('button', {name: openLabel}).dispatchEvent('click')]);
        await properties.waitForURL(/\/plus-gui\/sprite-properties-popout\.html#[0-9a-f-]+$/);
        const x = properties.getByRole('spinbutton', {name: 'x', exact: true});
        // The field commits on Enter or blur. Typing alone leaves the edit in the other window.
        await x.fill(String(edited));
        const vmX = () => page.evaluate(() => window.ReduxStore.getState().scratchGui.vm.runtime.targets
          .find(target => target.getName() === 'Sprite1').x);
        assert.equal(await vmX(), initial);

        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
        const deadline = Date.now() + 10000;
        while (await savedX() !== edited) {
          assert.ok(Date.now() < deadline, 'The saved project must contain the edit from the other window');
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        assert.equal(await vmX(), edited);
        assert.equal(await x.inputValue(), String(edited));
      }, project);
    } finally {
      await fs.rm(work, {recursive: true, force: true});
    }
  });
});
