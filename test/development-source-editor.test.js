const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createVSCodeSourceEditor} = require('../src-main/development-source-editor');

for (const platform of ['darwin', 'linux', 'win32']) test(
  `${platform}: VS Code receives one absolute file argument and fixed goto options without a shell`, async () => {
    const calls = [];
    const editor = createVSCodeSourceEditor({platform,
      userDirectory: platform === 'win32' ? 'C:\\Users\\fixture' : '/users/fixture', environment: {},
      isExecutable: () => true, execute: async (...args) => calls.push(args)});
    const file = platform === 'win32' ? 'C:\\selected folder\\src\\example.ts' : '/selected folder/src/example.ts';
    await editor({file, line: 12, column: 4, command: 'ignored', args: ['--install-extension', 'ignored']});
    assert.equal(calls.length, 1);
    const [command, args, options] = calls[0];
    assert.match(command, platform === 'win32' ? /Code\.exe$/u : /(?:\/bin\/code|\/usr\/bin\/code)$/u);
    assert.deepEqual(args, ['--reuse-window', '--goto', file + ':12:4']);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.timeout, 10_000);
  });

test('source editor discovery does not execute PATH or a renderer-provided command', () => {
  const checked = [];
  assert.equal(createVSCodeSourceEditor({platform: 'linux', environment: {PATH: '/untrusted'},
    isExecutable: file => { checked.push(file); return false; }, execute: () => assert.fail('must not execute')}), undefined);
  assert.deepEqual(checked, ['/usr/bin/code', '/usr/local/bin/code', '/usr/share/code/bin/code', '/snap/bin/code']);
  assert.equal(createVSCodeSourceEditor({platform: 'unknown', isExecutable: () => true}), undefined);
});

test('invalid positions and non-file targets never reach the IDE launcher', async () => {
  const calls = [];
  const editor = createVSCodeSourceEditor({platform: 'linux', isExecutable: () => true,
    execute: async (...args) => calls.push(args)});
  for (const target of [
    {file: 'src/example.ts', line: 1, column: 1},
    {file: 'https://example.test/a.ts', line: 1, column: 1},
    {file: 'vscode://command/anything', line: 1, column: 1},
    {file: '/selected/src/a.ts' + String.fromCharCode(0), line: 1, column: 1},
    {file: '/selected/src/a.ts', line: '1', column: 1},
    {file: '/selected/src/a.ts', line: 0, column: 1},
    {file: '/selected/src/a.ts', line: 1, column: Infinity}
  ]) await assert.rejects(editor(target), {code: 'LOCAL_EXTENSION_UNAVAILABLE'});
  assert.deepEqual(calls, []);
});

test('IDE startup errors are reduced to a stable error rather than exposing raw stderr', async () => {
  const editor = createVSCodeSourceEditor({platform: 'linux', isExecutable: () => true,
    execute: async () => { throw new Error('private launcher stderr'); }});
  await assert.rejects(editor({file: '/selected/src/a.ts', line: 1, column: 1}),
    error => error.code === 'LOCAL_EXTENSION_UNAVAILABLE' && error.message === 'LOCAL_EXTENSION_UNAVAILABLE');
});

test('source navigation is a startup opt-in and stays unavailable in standard and MAS builds', () => {
  const {readFileSync} = require('node:fs');
  const {runInNewContext} = require('node:vm');
  const flags = readFileSync(require.resolve('../config/feature-flags'), 'utf8');
  for (const [renderer, value, mas, expected] of [
    ['1', undefined, false, false], ['1', '0', false, false], ['1', 'true', false, false],
    ['1', '1', false, true], ['0', '1', false, false], ['1', '1', true, false]
  ]) {
    const exports = {};
    runInNewContext(flags, {exports, require, __dirname: __dirname,
      process: {env: {TW_PLUS_DESKTOP_RENDERER: renderer, TW_PLUS_DESKTOP_EXTENSION_SOURCE_NAVIGATION: value}, mas}});
    assert.equal(exports.localExtensionSourceNavigation, expected);
  }
});
