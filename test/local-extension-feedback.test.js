const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {transformSync} = require('@babel/core');

const renderer = path.resolve(__dirname, '../src-renderer-webpack/editor/gui');
const feedback = () => import('../src-renderer-webpack/editor/gui/source-build-feedback.mjs');
const load = (name, imports) => {
  const filename = path.join(renderer, name);
  const {code} = transformSync(readFileSync(filename, 'utf8'), {
    filename, configFile: false, babelrc: false,
    presets: [[require.resolve('@babel/preset-env'), {targets: {node: 'current'}, modules: 'commonjs'}],
      require.resolve('@babel/preset-react')]
  });
  const module = {exports: {}};
  new Function('require', 'module', 'exports', code)(name => {
    if (!Object.hasOwn(imports, name)) throw new Error('Unexpected renderer dependency: ' + name);
    return imports[name];
  }, module, module.exports);
  return module.exports;
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('build feedback keeps only bounded coordinates and measured values', async () => {
  const {sourceBuildDiagnostics, sourceBuildMeasurements, formatBuildBytes} = await feedback();
  const safe = {code: 'PARSE_ERROR', file: 'src/日本語.ts', line: 2, column: 4};
  assert.deepEqual(sourceBuildDiagnostics([{...safe, message: 'private', frame: 'source'},
    {...safe, file: '/home/private.ts'}, {...safe, file: 'src/../private.ts'},
    {...safe, line: Infinity}, {...safe, column: 10000000}, {...safe, code: '<script>'}]), [safe]);
  assert.equal(sourceBuildDiagnostics(Array(40).fill(safe)).length, 16);
  assert.deepEqual(sourceBuildMeasurements({inputBytes: 100, outputBytes: -1, payloadBytes: 200,
    additionalRuntimeDownloadBytes: 0, elapsedMs: NaN, privatePath: '/private/source'}),
  {inputBytes: 100, payloadBytes: 200, additionalRuntimeDownloadBytes: 0});
  assert.equal(sourceBuildMeasurements({outputBytes: Infinity}), undefined);
  assert.deepEqual([0, 1024, 1024 * 1024].map(formatBuildBytes), ['0 B', '1.0 KiB', '1.0 MiB']);
});

test('renderer preserves the last applied measurements through failure and updates unchanged output without reapplying', async () => {
  const listeners = {};
  const events = new Map();
  const updates = [];
  const applied = [];
  const initial = {session: 'lease', id: 'fixture', sha256: 'first', directory: '/chosen', mode: 'source',
    bytes: Buffer.from('// fixture'), measurements: {inputBytes: 100, payloadBytes: 200}};
  let failApply = false;
  let applyGate;
  const authoring = {
    inspect: async () => ({extensions: []}),
    onProjectReplacement: callback => { events.set('replacement', callback); return () => {}; },
    onDispose: () => () => {},
    applyDevelopmentBuild: async (build, authorize) => {
      if (applyGate) await applyGate;
      if (failApply) throw new Error('fixture transaction failed');
      assert.equal(await authorize(build), true);
      applied.push(build.sha256);
    }
  };
  const host = {
    start: async () => initial, authorize: async () => true, stop: async () => {},
    setEnabled: async (_session, enabled) => enabled ? initial : null,
    ...Object.fromEntries(['Build', 'Artifacts', 'Stopped'].map(name => ['on' + name, callback => {
      listeners[name] = callback;
      return () => {};
    }]))
  };
  const {connectLocalExtensionDevelopment} = load('local-extension-development.js', {
    './local-extension-authoring.js': {getExtensionAuthoringHost: () => authoring},
    './source-build-feedback.mjs': await feedback()
  });
  const connection = connectLocalExtensionDevelopment({extensionManager: {}}, host,
    code => assert.fail(code), sessions => updates.push(sessions));
  await connection.start('source');
  await flush();
  const current = () => updates.at(-1)[0];
  assert.deepEqual(current().measurements, initial.measurements);
  const diagnostics = [{code: 'PARSE_ERROR', file: 'src/index.ts', line: 2, column: 4, message: 'private'}];
  listeners.Artifacts({session: 'lease', code: 'LOCAL_EXTENSION_SOURCE_FAILED', diagnostics});
  assert.deepEqual(current().buildDiagnostics, [{code: 'PARSE_ERROR', file: 'src/index.ts', line: 2, column: 4}]);
  assert.deepEqual(current().measurements, initial.measurements);
  listeners.Artifacts({session: 'lease', code: 'LOCAL_EXTENSION_SOURCE_FAILED', diagnostics: [{...diagnostics[0], line: 3}]});
  assert.equal(current().buildDiagnostics[0].line, 3);
  listeners.Artifacts({session: 'lease', waiting: false});
  listeners.Build({...initial, measurements: {inputBytes: 110, payloadBytes: 200, privatePath: 'private'}});
  await flush();
  assert.deepEqual(applied, ['first']);
  assert.deepEqual(current().buildDiagnostics, []);
  assert.deepEqual(current().measurements, {inputBytes: 110, payloadBytes: 200});
  failApply = true;
  listeners.Build({...initial, sha256: 'second', measurements: {inputBytes: 500}});
  await flush();
  assert.equal(current().appliedDigest, 'first');
  assert.deepEqual(current().measurements, {inputBytes: 110, payloadBytes: 200});
  failApply = false;
  let release;
  applyGate = new Promise(resolve => { release = resolve; });
  listeners.Build({...initial, sha256: 'third', measurements: {inputBytes: 700}});
  await flush();
  listeners.Artifacts({session: 'lease', code: 'LOCAL_EXTENSION_SOURCE_FAILED', diagnostics});
  await connection.setEnabled('lease', false);
  release();
  await flush();
  assert.deepEqual(current().buildDiagnostics, []);
  assert.deepEqual(current().measurements, {inputBytes: 110, payloadBytes: 200});
  assert.equal(current().appliedDigest, 'first');
  connection.dispose();
});

test('the renderer reports the applied digest with runtime diagnostics and drops late locations from earlier builds', async () => {
  const listeners = {};
  const updates = [];
  const requests = [];
  const opened = [];
  let rejectOpen;
  const first = {session: 'lease', id: 'fixture', sha256: 'a'.repeat(64), sourceMapSHA256: 'b'.repeat(64),
    bytes: Buffer.from('// first'), directory: '/chosen', mode: 'artifact'};
  const second = {...first, sha256: 'c'.repeat(64), sourceMapSHA256: 'd'.repeat(64), bytes: Buffer.from('// second')};
  const authoring = {
    inspect: async () => ({extensions: []}),
    onProjectReplacement: () => () => {},
    onDispose: () => () => {},
    applyDevelopmentBuild: async () => {}
  };
  let observeError;
  const vm = {extensionManager: {getExtensionServicePort: () => ({observeSandboxErrors(listener) {
    observeError = listener;
    return () => {};
  }})}};
  const host = {
    start: async () => first,
    stop: async () => {},
    retainDiagnostics: async () => true,
    openSource: (token, location) => new Promise((_resolve, reject) => { opened.push({token, location}); rejectOpen = reject; }),
    resolveDiagnostic: (...args) => new Promise(resolve => { requests.push({args, resolve}); }),
    ...Object.fromEntries(['Build', 'Artifacts', 'Stopped'].map(name => ['on' + name, callback => {
      listeners[name] = callback;
      return () => {};
    }]))
  };
  const {connectLocalExtensionDevelopment} = load('local-extension-development.js', {
    './local-extension-authoring.js': {getExtensionAuthoringHost: () => authoring},
    './source-build-feedback.mjs': await feedback()
  });
  const connection = connectLocalExtensionDevelopment(vm, host, code => assert.fail(code), sessions => updates.push(sessions));
  await connection.start('artifact');
  await flush();
  const current = () => updates.at(-1)[0];
  const location = {file: 'src/extension.ts', line: 37, column: 43};
  const runtimeError = (build, line) => observeError({id: build.id, code: build.bytes.toString(), line, column: 42});

  runtimeError(first, 84);
  assert.deepEqual(requests[0].args, [first.session, first.sha256, first.sourceMapSHA256, 84, 42]);
  requests[0].resolve(location);
  await flush();
  assert.deepEqual(current().diagnostic, {...location, sha256: first.sha256});

  await connection.openSource(first.session, {...current().diagnostic, line: 999});
  assert.equal(opened.length, 0);
  const opening = connection.openSource(first.session, current().diagnostic);
  assert.deepEqual(opened, [{token: first.session, location: {...location, sha256: first.sha256}}]);

  runtimeError(first, 85);
  listeners.Build(second);
  await flush();
  assert.equal(current().appliedDigest, second.sha256);
  assert.equal(current().diagnostic, null);
  rejectOpen(new Error('old IDE failure'));
  await opening;
  assert.equal(current().error, null);
  const updateCount = updates.length;
  requests[1].resolve(location);
  await flush();
  assert.equal(updates.length, updateCount);
  assert.equal(current().diagnostic, null);

  runtimeError(second, 84);
  assert.deepEqual(requests[2].args, [second.session, second.sha256, second.sourceMapSHA256, 84, 42]);
  requests[2].resolve(location);
  await flush();
  assert.deepEqual(current().diagnostic, {...location, sha256: second.sha256});
  const failed = connection.openSource(second.session, current().diagnostic);
  rejectOpen(new Error('IDE unavailable'));
  await failed;
  assert.equal(current().error, 'LOCAL_EXTENSION_UNAVAILABLE');
  connection.dispose();
});

test('development dialog renders shared capacity and safe compile coordinates separately from runtime errors', async () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  const {LocalExtensionDevelopmentDialog} = load('local-extension-development-dialog.jsx', {
    react: React,
    'scratch-gui/src/components/modal/modal.jsx': ({children}) => React.createElement('section', null, children),
    '@kubohiroya/turbowarp-extension-security-dialog': {parseExtensionMetadata: () => ({name: 'fixture'})},
    '@kubohiroya/turbowarp-extension-security-dialog/react': {
      ExtensionRow: ({details, children}) => React.createElement('li', null, details, children)
    },
    '@kubohiroya/turbowarp-extension-security-dialog/project-review.css': {},
    './desktop-settings-menu.css': {},
    './source-build-feedback.mjs': await feedback()
  });
  for (const locale of ['ja', 'en']) {
    const markup = renderToStaticMarkup(React.createElement(LocalExtensionDevelopmentDialog, {
      locale, errorText: code => code,
      sessions: [{token: 'lease', id: 'fixture', sourceHeader: '', mode: 'source', directory: '/chosen',
        buildError: 'LOCAL_EXTENSION_SOURCE_FAILED',
        buildDiagnostics: [{code: 'PARSE_ERROR', file: 'src/index.ts', line: 2, column: 4}],
        diagnostic: {file: 'src/runtime.ts', line: 5, column: 6},
        measurements: {payloadBytes: 2 * 1024 * 1024, additionalRuntimeDownloadBytes: 0, elapsedMs: 100}}]
    }));
    for (const text of ['src/index.ts:2:4 (PARSE_ERROR)', 'src/runtime.ts:5:6', '2.0 MiB', '0 B', '100 ms']) {
      assert.ok(markup.includes(text), text);
    }
    assert.ok(markup.includes(locale === 'ja' ? '前回の正常ビルド' : 'Last successful build'));
    assert.ok(markup.includes(locale === 'ja' ? '拡張間で共有' : 'shared across extensions'));
  }
});

test('the shared dialog frame keeps feedback associated with each source session', async () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  let sharedProps;
  const {LocalExtensionDevelopmentDialog} = load('local-extension-development-dialog.jsx', {
    react: React,
    'scratch-gui/src/components/modal/modal.jsx': ({children}) => React.createElement('section', null, children),
    '@kubohiroya/turbowarp-extension-security-dialog': {parseExtensionMetadata: () => ({name: 'fixture'})},
    '@kubohiroya/turbowarp-extension-security-dialog/react': {
      ExtensionDevelopment: props => {
        sharedProps = props;
        return React.createElement(props.DialogFrame, {title: 'shared'},
          React.createElement('p', null, 'Shared development controls'));
      }
    },
    '@kubohiroya/turbowarp-extension-security-dialog/project-review.css': {},
    './desktop-settings-menu.css': {},
    './source-build-feedback.mjs': await feedback()
  });
  const onToggle = () => assert.fail('Rendering must not change a session');
  const onOpenSource = () => assert.fail('Rendering must not launch an IDE');
  const sessions = [
    {token: 'failed', id: 'first', directory: '/first', mode: 'source', buildError: 'LOCAL_EXTENSION_SOURCE_FAILED',
      buildDiagnostics: [{code: 'PARSE_ERROR', file: 'src/first.ts', line: 2, column: 4}],
      measurements: {inputBytes: 1024}},
    {token: 'ok', id: 'second', directory: '/second', mode: 'source', measurements: {outputBytes: 2048}},
    {token: 'artifact', id: 'artifact', directory: '/artifact', mode: 'artifact', measurements: {inputBytes: 999}}
  ];
  for (const locale of ['ja', 'en']) {
    const markup = renderToStaticMarkup(React.createElement(LocalExtensionDevelopmentDialog, {locale, sessions, onToggle, onOpenSource}));
    assert.ok(markup.includes('Shared development controls'));
    const first = /data-feedback-session="failed"[^>]*>([\s\S]*?)<\/section>/.exec(markup)?.[1];
    const second = /data-feedback-session="ok"[^>]*>([\s\S]*?)<\/section>/.exec(markup)?.[1];
    assert.ok(first?.includes('src/first.ts:2:4 (PARSE_ERROR)') && first.includes('1.0 KiB'));
    assert.ok(second?.includes('2.0 KiB') && !second.includes('src/first.ts'));
    assert.ok(!markup.includes('data-feedback-session="artifact"'));
    assert.ok(!first.includes('0 B'), 'Unknown measurements must not be shown as zero');
    assert.ok(markup.includes(locale === 'ja' ? '前回の正常ビルド' : 'Last successful build'));
    assert.equal(sharedProps.onToggle, onToggle);
    assert.equal(sharedProps.onOpenSource, onOpenSource);
    assert.deepEqual(sharedProps.sessions.map(session => session.execution), ['sandboxed', 'sandboxed', 'sandboxed']);
  }
});

test('initial and resumed failures display coordinates without applying a build or losing prior measurements', async () => {
  const listeners = {};
  const updates = [];
  const notifications = [];
  let applied = 0;
  const authoring = {inspect: async () => ({extensions: []}),
    onProjectReplacement: () => () => {}, onDispose: () => () => {},
    applyDevelopmentBuild: async () => { applied++; }};
  const diagnostic = {code: 'PARSE_ERROR', file: 'src/index.ts', line: 2, column: 4};
  const failed = {sourceFailure: {code: 'LOCAL_EXTENSION_SOURCE_FAILED', diagnostics: [diagnostic]}};
  const initial = {session: 'lease', id: 'fixture', directory: '/chosen', mode: 'source',
    sha256: 'first', bytes: Buffer.from('// fixture'), measurements: {inputBytes: 100}};
  let startResult = failed;
  let resumeResult = failed;
  const host = {start: async () => startResult, stop: async () => {},
    setEnabled: async (_token, enabled) => enabled ? resumeResult : null,
    ...Object.fromEntries(['Build', 'Artifacts', 'Stopped'].map(name => ['on' + name, callback => {
      listeners[name] = callback; return () => {};
    }]))};
  const {connectLocalExtensionDevelopment} = load('local-extension-development.js', {
    './local-extension-authoring.js': {getExtensionAuthoringHost: () => authoring},
    './source-build-feedback.mjs': await feedback()
  });
  const connection = connectLocalExtensionDevelopment({extensionManager: {}}, host,
    (...args) => notifications.push(args), sessions => updates.push(sessions));
  await connection.start('source');
  assert.deepEqual(notifications, [['LOCAL_EXTENSION_SOURCE_FAILED', [diagnostic]]]);
  assert.equal(applied, 0);
  assert.equal(updates.length, 0);
  startResult = initial;
  await connection.start('source');
  await flush();
  assert.equal(applied, 1);
  await connection.setEnabled('lease', false);
  await connection.setEnabled('lease', true);
  const current = () => updates.at(-1)[0];
  assert.equal(current().enabled, false);
  assert.deepEqual(current().buildDiagnostics, [diagnostic]);
  assert.deepEqual(current().measurements, initial.measurements);
  assert.equal(current().appliedDigest, 'first');
  assert.equal(applied, 1);
  resumeResult = {...initial, measurements: {inputBytes: 120}};
  await connection.setEnabled('lease', true);
  await flush();
  assert.equal(current().enabled, true);
  assert.deepEqual(current().buildDiagnostics, []);
  assert.deepEqual(current().measurements, {inputBytes: 120});
  assert.equal(applied, 1);
  let finish;
  host.start = () => new Promise(resolve => { finish = resolve; });
  host.cancelStart = async () => {};
  host.stop = async () => assert.fail('A cancelled failed addition must not stop existing sessions');
  const cancelled = connection.start('source');
  connection.cancelStart();
  finish(failed);
  await cancelled;
  assert.equal(notifications.length, 1);
  assert.equal(current().enabled, true);
  host.stop = async () => {};
  connection.dispose();
});

test('initial failure coordinates render without a session in legacy and shared dialogs', async () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  for (const shared of [false, true]) {
    const {LocalExtensionDevelopmentDialog} = load('local-extension-development-dialog.jsx', {
      react: React,
      'scratch-gui/src/components/modal/modal.jsx': ({children}) => React.createElement('section', null, children),
      '@kubohiroya/turbowarp-extension-security-dialog': {parseExtensionMetadata: () => ({})},
      '@kubohiroya/turbowarp-extension-security-dialog/react': shared ? {
        ExtensionDevelopment: props => React.createElement(props.DialogFrame, {title: 'shared'}, props.error)
      } : {},
      '@kubohiroya/turbowarp-extension-security-dialog/project-review.css': {},
      './desktop-settings-menu.css': {}, './source-build-feedback.mjs': await feedback()
    });
    for (const locale of ['ja', 'en']) {
      const props = {locale, sessions: [], error: 'LOCAL_EXTENSION_SOURCE_FAILED',
        errorDiagnostics: [{code: 'PARSE_ERROR', file: 'src/index.ts', line: 2, column: 4}]};
      const markup = renderToStaticMarkup(React.createElement(LocalExtensionDevelopmentDialog, props));
      assert.equal((markup.match(/src\/index.ts:2:4 \(PARSE_ERROR\)/g) ?? []).length, 1);
      assert.ok(!markup.includes('data-feedback-session='));
      assert.ok(!markup.includes('Last successful build measurements'));
      const cleared = renderToStaticMarkup(React.createElement(LocalExtensionDevelopmentDialog, {...props, error: null}));
      assert.ok(!cleared.includes('src/index.ts'));
    }
  }
});
