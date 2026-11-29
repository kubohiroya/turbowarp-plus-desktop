const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createStandardExtensionBuilder} = require('../src-main/standard-extension-source-build');
const {installGitHubExtensionSourceJobs} = require('../src-main/github-extension-source-jobs');

test('the real host cannot expose a source capability without a supported verified compiler', () => {
  const builder = createStandardExtensionBuilder({isPackaged: true, resources: '/missing/source-build-payload'});
  assert.equal(builder, null);
  for (const platform of ['win32', 'linux']) assert.equal(createStandardExtensionBuilder({platform, isPackaged: true}), null);
  assert.equal(createStandardExtensionBuilder({platform: 'darwin', mas: true, isPackaged: true}), null);
  const contents = new EventEmitter();
  contents.mainFrame = {url: 'tw-editor://./plus-gui/gui.html'};
  const events = new Map(), handlers = new Map();
  installGitHubExtensionSourceJobs({on: (name, callback) => events.set(name, callback),
    handle: (name, callback) => handlers.set(name, callback)}, contents, {enabled: true, builder});
  const event = {sender: contents, senderFrame: contents.mainFrame};
  events.get('github-extension-source-enabled')(event);
  assert.equal(event.returnValue, false);
  for (const name of ['environment', 'begin', 'prepare', 'build', 'status', 'result', 'cancel']) {
    assert.throws(() => handlers.get('github-extension-source-' + name)(event), {code: 'GITHUB_EXTENSION_SOURCE_UNAVAILABLE'});
  }
  contents.emit('destroyed');
  console.log(JSON.stringify({platform: process.platform, arch: process.arch, unsupportedOrMissingPayloadRejected: true}));
});
