const {app, BrowserWindow, dialog, shell} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const configuration = JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'source-verification-config.json'), 'utf8'));
const root = configuration.stage;
const product = path.join(root, 'product-root');
const events = [];
const finish = (error, extra = {}) => {
  fs.writeFileSync(path.join(root, 'product-probe.json'), JSON.stringify({
    passed: !error, error: error?.stack, electron: process.versions.electron,
    platform: process.platform, arch: process.arch, events, ...extra
  }, null, 2));
  for (const window of BrowserWindow.getAllWindows()) window.destroy();
  app.exit(error ? 1 : 0);
};
process.on('uncaughtException', error => finish(error));
process.on('unhandledRejection', error => finish(error));
app.setPath('userData', path.join(root, 'headless-profile'));
app.setPath('sessionData', path.join(root, 'headless-session'));
app.setActivationPolicy('prohibited');
app.dock?.hide();
app.focus = () => { events.push('suppressed app focus'); };
for (const name of ['show', 'showInactive', 'focus']) BrowserWindow.prototype[name] = function () {
  events.push('suppressed window ' + name);
};
for (const name of ['showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showOpenDialogSync', 'showSaveDialog']) {
  dialog[name] = () => { throw new Error('Native dialog prohibited: ' + name); };
}
shell.openExternal = () => { throw new Error('Opening an external application is prohibited'); };
delete process.env.TW_PLUS_DESKTOP_RENDERER;
process.env.TW_PLUS_DESKTOP_MERGE_PLAN_MCP = '0';
process.env.TW_PLUS_DESKTOP_AI_AGENTS = '0';
delete process.env.TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD;
app.enableSandbox();
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
require(path.join(product, 'src-main/protocols.js'));
const AbstractWindow = require(path.join(product, 'src-main/windows/abstract.js'));
const options = AbstractWindow.prototype.getWindowOptions;
AbstractWindow.prototype.getWindowOptions = function () {
  const value = options.call(this);
  return {...value, show: false, webPreferences: {...value.webPreferences, offscreen: true, backgroundThrottling: false}};
};
const builderModule = require(path.join(product, 'src-main/standard-extension-source-build.js'));
const builderFactory = builderModule.createStandardExtensionBuilder;
builderModule.createStandardExtensionBuilder = options => {
  const builder = builderFactory(options);
  if (!builder || configuration.liveGitHub) return builder;
  builder.resolveGitHubSnapshot = async (repository, {ref, signal}) => {
    assert.equal(repository,'kubohiroya/turbowarp-extension-template'); assert.equal(ref,'v0.13.2'); signal.throwIfAborted();
    const fixture = JSON.parse(fs.readFileSync(path.join(root,'template-source-commit.json'),'utf8'));
    return {source:fixture.source, files:new Map(fixture.files.map(([name,bytes])=>[name,Buffer.from(bytes,'base64')])),
      measurements:{downloadBytes:0}};
  };
  return builder;
};
const EditorWindow = require(path.join(product, 'src-main/windows/editor.js'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  const editor = new EditorWindow(null, false);
  // The workspace hub needs a focused document to grant editing in this offscreen renderer.
  editor.window.webContents.debugger.attach();
  await editor.window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled: true});
  editor.window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) fs.appendFileSync(path.join(root, 'product-console.log'), message + '\n');
  });
  editor.window.webContents.on('render-process-gone', (_event, details) => finish(new Error(JSON.stringify(details))));
  const evaluate = code => editor.window.webContents.executeJavaScript(code);
  const started = Date.now();
  while (Date.now() - started < 45000) {
    const state = await evaluate(`({ready: document.readyState, text: document.body?.innerText?.slice(0,1000),
      capability: Boolean(window.EditorPreload?.githubExtensionSource),
      vmGlobals: Object.keys(window).filter(key => /^(vm|store)$|scratch|turbowarp/iu.test(key))})`).catch(() => null);
    fs.writeFileSync(path.join(root, 'product-probe-current.json'), JSON.stringify(state, null, 2));
    if (state?.capability && state.vmGlobals.includes('vm')) {
      assert.equal(editor.window.isVisible(), false);
      assert.equal(editor.window.webContents.getURL().split(/[?#]/u, 1)[0], 'tw-editor://./plus-gui/gui.html');
      const wait = async expression => {
        const until = Date.now() + 55000;
        while (Date.now() < until) {
          const value = await evaluate(expression);
          if (value) return value;
          await sleep(100);
        }
        await evaluate(`(() => {const button=Array.from(document.querySelectorAll('button')).find(value=>/詳細ログを表示|View.*log|Show.*log/iu.test(value.textContent));button?.click();return true;})()`);
        await sleep(100);
        fs.writeFileSync(path.join(root,'product-flow-timeout.json'),JSON.stringify(await evaluate(`({text:document.body.innerText,
          textareas:Array.from(document.querySelectorAll('textarea')).map(value=>value.value),
          buttons:Array.from(document.querySelectorAll('button')).map(value=>({text:value.textContent,testId:value.getAttribute('data-testid')}))})`),null,2));
        fs.writeFileSync(path.join(root,'product-flow-timeout.png'),(await editor.window.webContents.capturePage()).toPNG());
        throw new Error('Product condition timed out: ' + expression);
      };
      const click = expression => evaluate(`(() => { const button = ${expression};
        if (!button) throw new Error('Missing product control'); button.click(); return true; })()`);
      const button = pattern => `Array.from(document.querySelectorAll('button')).find(value => ${pattern}.test(value.textContent))`;
      await wait(`Boolean(window.vm?.runtime?.targets?.length)`);
      await evaluate(`(async()=>{vm.stopAll(); await vm.saveProjectSb3(); const value=await vm.toJSON(); window.sourceTestOriginal = typeof value === "string" ? JSON.parse(value) : value; return true;})()`);
      // The workspace can take DOM focus during startup and close the menu.
      // Only reopen a collapsed menu. Never repeat the command itself.
      const sourceItem = button('/GitHubのソースから拡張を追加|Add Extension from GitHub Source/u');
      await wait(`(() => {
        if (${sourceItem}) return true;
        const trigger = ${button('/⚙️/u')};
        if (trigger?.getAttribute('aria-expanded') === 'false') trigger.click();
        return false;
      })()`);
      await click(sourceItem);
      await wait(`Boolean(document.querySelector('input[placeholder="owner/repo"]'))`);
      const environment = await evaluate('EditorPreload.githubExtensionSource.environment()');
      assert.equal(environment.additionalRuntimeDownloadBytes, 0);
      assert.equal(environment.cacheBytes, 0);
      if (!configuration.overlays.length) await wait(`/同梱の共有ツール|Bundled shared tools/u.test(document.body.innerText)`);
      await evaluate(`(() => {
        const set = (input,value) => {Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
          input.dispatchEvent(new Event('input',{bubbles:true}));};
        set(document.querySelector('input[placeholder="owner/repo"]'),'kubohiroya/turbowarp-extension-template');
        set(document.querySelector('input[placeholder="HEAD"]'),'v0.13.2'); return true;
      })()`);
      const initialIds = await evaluate(`Array.from(vm.extensionManager._loadedExtensions.keys())`);
      const reports = [];
      for (const allow of [false, true]) {
        await wait(`!${button('/ソースを取得してビルド|Fetch Source and Build/u')}.disabled`);
        await click(button('/ソースを取得してビルド|Fetch Source and Build/u'));
        await wait(`Boolean(${button('/作品への追加・実行許可を確認|Review Addition and Execution Permission/u')})`);
        assert.deepEqual(await evaluate(`Array.from(vm.extensionManager._loadedExtensions.keys())`), initialIds);
        await click(button('/作品への追加・実行許可を確認|Review Addition and Execution Permission/u'));
        await wait(`Boolean(document.querySelector('[data-testid="tw-plus-allow"]'))`);
        await click(`document.querySelector('[data-testid="tw-plus-${allow ? 'allow' : 'deny'}"]')`);
        if (!allow) {
          await wait(`/実行許可が得られなかった|Execution permission was not granted/u.test(document.body.innerText)`);
          const original = await evaluate('window.sourceTestOriginal');
          const after = await evaluate('(async()=>{const value=await vm.toJSON();return typeof value === "string" ? JSON.parse(value) : value;})()');
          fs.writeFileSync(path.join(root,'denial-project-comparison.json'),JSON.stringify({original,after},null,2));
          assert.deepEqual(after,original);
          reports.push({name:'real VM permission denial', originalProjectPreserved:true});
        } else {
          await wait(`/作品に追加しました|Added to the project/u.test(document.body.innerText)`);
          const ids = await evaluate(`Array.from(vm.extensionManager._loadedExtensions.keys())`);
          const added = ids.filter(id => !initialIds.includes(id));
          assert.equal(added.length, 1);
          // A new project saves only the extensions it uses, so place one block of the added extension.
          await evaluate(`(() => {
            const id = ${JSON.stringify(added[0])};
            const block = vm.runtime._blockInfo.find(category => category.id === id)?.blocks
              .find(value => value.info?.opcode && value.json?.type);
            if (!block) throw new Error('The added extension has no block to place');
            vm.editingTarget.blocks.createBlock({id: 'source-product-probe', opcode: block.json.type,
              inputs: {}, fields: {}, next: null, parent: null, shadow: false, topLevel: true, x: 0, y: 0});
            return true;
          })()`);
          const bytes = await evaluate(`(async()=>Array.from(new Uint8Array(await (await vm.saveProjectSb3()).arrayBuffer())))()`);
          fs.writeFileSync(path.join(root,'product-installed.sb3'),Buffer.from(bytes));
          const Zip = require(configuration.zipModule);
          const archive = await Zip.loadAsync(Buffer.from(bytes));
          const project = JSON.parse(await archive.file('project.json').async('string'));
          const spec = project.turboWarpPlus.extensions.find(value => value.id === added[0]);
          assert.equal(spec.execution,'sandboxed');
          assert.equal(spec.source.url,'https://github.com/kubohiroya/turbowarp-extension-template/tree/13ff059a303963e583ca1d7a7f06ca158d05ae71');
          const digest = require('node:crypto').createHash('sha256').update(await archive.file(spec.source.path).async('nodebuffer')).digest('hex');
          assert.equal(digest,spec.sha256);
          if (configuration.expectedBuildRecords) {
            assert.equal(project.turboWarpPlus.schemaVersion, 2);
            assert.equal(spec.build.artifacts.length, 4);
            assert.deepEqual(spec.build.receipt.source, {kind:'github',repository:'kubohiroya/turbowarp-extension-template',commit:'13ff059a303963e583ca1d7a7f06ca158d05ae71'});
            for (const artifact of spec.build.artifacts) {
              const actual = require('node:crypto').createHash('sha256').update(await archive.file(artifact.path).async('nodebuffer')).digest('hex');
              assert.equal(actual, artifact.sha256);
              assert.equal(actual, spec.build.receipt.outputs[artifact.file]);
            }
          }
          await evaluate(`(() => {window.sourceReopened=false;window.sourceReopenError=null;
            void vm.loadProject(new Uint8Array(${JSON.stringify(bytes)})).then(()=>{window.sourceReopened=true;},error=>{window.sourceReopenError=String(error);});return true;})()`);
          let reopenReviews = 0;
          for (let attempt = 0; attempt < 2; attempt++) {
            await wait(`window.sourceReopened || window.sourceReopenError || Boolean(document.querySelector('[data-testid="twextsec-enable-all"], [data-testid="tw-plus-allow"]'))`);
            if (await evaluate('window.sourceReopened || window.sourceReopenError')) break;
            assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(digest)})`), true);
            await click(`document.querySelector('[data-testid="twextsec-enable-all"], [data-testid="tw-plus-allow"]')`);
            reopenReviews++;
          }
          await wait(`window.sourceReopened || window.sourceReopenError`);
          assert.equal(await evaluate('window.sourceReopenError'), null);
          assert.equal(await evaluate(`vm.extensionManager._loadedExtensions.has(${JSON.stringify(added[0])})`), true);
          const reopened = await evaluate(`(async()=>Array.from(new Uint8Array(await (await vm.saveProjectSb3()).arrayBuffer())))()`);
          const reopenedArchive = await Zip.loadAsync(Buffer.from(reopened));
          const reopenedProject = JSON.parse(await reopenedArchive.file('project.json').async('string'));
          assert.deepEqual(reopenedProject.turboWarpPlus.extensions.find(value=>value.id===spec.id), spec);
          for (const artifact of spec.build?.artifacts ?? []) {
            assert.deepEqual(await reopenedArchive.file(artifact.path).async('uint8array'), await archive.file(artifact.path).async('uint8array'));
          }
          reports.push({name:'real IPC compiler and Loader into real VM',id:added[0],sha256:digest,sb3BytesAndCommitPreserved:true,
            reloadedAndSaved:true,reopenReviews,buildReceiptAndFourArtifactsPreserved:Boolean(spec.build)});
        }
      }
      return finish(null, {state, sandboxEnabled: editor.window.webContents.getLastWebPreferences().sandbox,
        contextIsolation: editor.window.webContents.getLastWebPreferences().contextIsolation,
        noVisibleWindows: BrowserWindow.getAllWindows().every(window => !window.isVisible()),
        realProductRenderer: true, realPreload: true, realVM: true, realIPC: true, reports, environment,
        sourceModuleOverlays: configuration.overlays, sourceAcquisitionUsesPinnedGitFixture: !configuration.liveGitHub});
    }
    await sleep(250);
  }
  throw new Error('The product renderer did not become ready');
}).catch(error => finish(error));
