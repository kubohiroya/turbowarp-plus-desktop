const assert = require('node:assert/strict');
const {app, BrowserWindow} = require('electron');
const {confirmPublication} = require('../../src-main/local-git/publication-confirmation');

app.setPath('userData', process.argv[2]);
app.dock?.hide();
app.enableSandbox();

async function run () {
  const parent = new BrowserWindow({show: false});
  const intent = {
    goal: 'pr', remote: 'https://github.com/fixture/project.git',
    head: 'tw-plus/pr-sample', base: 'main', baseOid: 'b'.repeat(40), commitOid: 'a'.repeat(40),
    title: '<img src=x> sample', body: 'One change'
  };
  for (const stack of [false, true]) {
    const controller = new AbortController();
    let win;
    class HiddenWindow extends BrowserWindow {
      show () { win = this; }
    }
    const options = stack ? {...intent, goal: 'merge', base: 'parent', stackParent: {number: 4, targetBase: 'main'}} : intent;
    const result = confirmPublication(parent, options, 'fixture', controller.signal, true, HiddenWindow);
    for (let i = 0; i < 100 && !win; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(win && !win.isVisible());
    const state = await win.webContents.executeJavaScript(`(async () => {
      const el = id => document.getElementById(id);
      for (let i = 0; i < 100 && el('approve').disabled; i++) await new Promise(resolve => setTimeout(resolve, 20));
      return {
        title: el('title').textContent, images: document.images.length, repo: el('repository').textContent,
        effect: el('effect').textContent, merge: !el('merge').hasAttribute('hidden'), action: el('approve').textContent,
        saved: el('persist').checked, visible: !el('approve').disabled,
        isolated: typeof require === 'undefined' && typeof window.EditorPreload === 'undefined'
      };
    })()`);
    assert.deepEqual(state, {title: intent.title, images: 0, repo: 'fixture/project',
      effect: stack ? 'main に反映' : 'main は変わりません', merge: stack,
      action: stack ? '作成して自動マージを許可' : '送信して PR を作成', saved: false, visible: true, isolated: true});
    if (stack) controller.abort();
    else await win.webContents.executeJavaScript("document.getElementById('cancel').click()");
    assert.equal(await result, false);
  }
  parent.destroy();
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
