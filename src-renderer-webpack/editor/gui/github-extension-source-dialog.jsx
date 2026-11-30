import React from 'react';
import Modal from 'scratch-gui/src/components/modal/modal.jsx';
import {ExtensionRow} from '@kubohiroya/turbowarp-extension-security-dialog/react';
import reviewStyles from '@kubohiroya/turbowarp-extension-security-dialog/project-review.css';
import styles from './desktop-settings-menu.css';
import {formatBuildBytes} from './source-build-feedback.mjs';

const text = locale => locale.startsWith('ja') ? {
  title: 'GitHubのソースから拡張を追加', repository: 'GitHubリポジトリ', ref: 'ブランチ・タグ・コミット',
  refHint: '省略すると現在のHEADを確認します。', inspect: 'ソースを取得してビルド',
  intro: 'リポジトリのソースを取得してビルドします。必要な共有ツールは初回の操作時に取得します。作品への追加と実行許可は、その後に確認します。',
  fetching: '必要なツールを確認・取得し、ソースを取得しています…', building: '確認したソースをビルドしています…',
  checking: '利用する共有ツールを確認しています…', tools: '共有ビルドツール', download: '必要なダウンロード', cache: '保存済みの共有ツール',
  clearTools: '取得済みツールを削除', temporary: '取得・展開ファイルの容量上限',
  adding: '作品への追加と実行許可を確認しています…', cancelling: '取り消しています…',
  cancel: '取り消す', back: '入力に戻る', close: '閉じる', add: '作品への追加・実行許可を確認…',
  sandboxed: 'サンドボックス内で実行・作品に同梱', revision: '確認したソースのコミット', details: '検証結果の詳細',
  buildRecord: 'ビルド記録と4成果物も作品に保存します。',
  measurements: 'このビルドの計測値', input: '入力', output: '出力', shared: '共有ビルドツール', elapsed: 'ビルド時間',
  added: '作品に追加しました。SB3を保存すると拡張のコードも保存されます。',
  error: '追加できませんでした。', invalid: 'owner/repo、またはGitHubリポジトリのHTTPS URLと、有効なrefを入力してください。',
  unavailable: 'この作品ではソースからの追加を利用できません。', expired: '確認した候補の保持期限が切れました。もう一度取得してください。',
  rateLimit: 'GitHubの取得回数の上限に達しました。時間をおいて、もう一度取得してください。',
  timeout: '確認の待ち時間が切れました。もう一度操作してください。',
  denied: '実行許可が得られなかったため、追加しませんでした。', duplicate: 'このIDの拡張は既に作品にあります。',
  changed: '作品が変更されました。追加する作品を確認してやり直してください。',
  recovery: '元の作品を復元できませんでした。エラー画面の内容を確認し、エディターを再読み込みしてください。'
} : {
  title: 'Add Extension from GitHub Source', repository: 'GitHub repository', ref: 'Branch, tag or commit',
  refHint: 'Leave blank to inspect the current HEAD.', inspect: 'Fetch Source and Build',
  intro: 'Fetch and build the repository source. Shared tools are downloaded on the first build. Adding it to this project and allowing execution are confirmed afterwards.',
  fetching: 'Checking or downloading the tools and fetching source…', building: 'Building the inspected source…', adding: 'Confirming the addition and execution permission…',
  checking: 'Checking the shared build tools…', tools: 'Shared build tools', download: 'Required download', cache: 'Saved shared tools',
  clearTools: 'Delete Downloaded Tools', temporary: 'Download and extraction file size limit',
  cancelling: 'Cancelling…', cancel: 'Cancel', back: 'Back to Input', close: 'Close', add: 'Review Addition and Execution Permission…',
  sandboxed: 'Runs in the sandbox; embedded in the project', revision: 'Inspected source commit', details: 'Verified details',
  buildRecord: 'The build record and all four artifacts are also saved in the project.',
  measurements: 'This build’s measurements', input: 'Input', output: 'Output', shared: 'Shared build tools', elapsed: 'Build time',
  added: 'Added to the project. Saving the SB3 also saves the extension code.', error: 'The extension could not be added.',
  invalid: 'Enter owner/repo or an HTTPS GitHub repository URL and a valid ref.',
  unavailable: 'Adding from source is unavailable in this project.', expired: 'The inspected candidate expired. Fetch it again.',
  rateLimit: 'The GitHub request limit was reached. Wait before fetching again.', timeout: 'The confirmation timed out. Try again.',
  denied: 'Execution permission was not granted. The extension was not added.', duplicate: 'This extension ID already exists in the project.',
  changed: 'The project changed. Check the target project and try again.',
  recovery: 'The original project could not be restored. Check the error dialog and reload the editor.'
};

export function GitHubExtensionSourceDialog ({locale, state, connection, onClose}) {
  const t = text(locale);
  const [repository, setRepository] = React.useState('');
  const [ref, setRef] = React.useState('');
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; void connection.cancel(); };
  }, [connection]);
  const phase = state.phase;
  const busy = ['checking', 'fetching', 'building', 'adding', 'cancelling'].includes(phase);
  const disabled = busy || phase === 'recovery';
  const candidate = state.candidate;
  const message = state.error === 'GITHUB_EXTENSION_SOURCE_RATE_LIMIT' ? t.rateLimit : state.error === 'TIMEOUT' ? t.timeout :
    state.error === 'GITHUB_EXTENSION_SOURCE_INVALID_REFERENCE' ? t.invalid :
    state.error === 'GITHUB_EXTENSION_SOURCE_EXPIRED' ? t.expired :
      state.error === 'GITHUB_EXTENSION_SOURCE_UNAVAILABLE' ? t.unavailable :
        state.error === 'TRUST_DENIED' ? t.denied : state.error === 'DUPLICATE_EXTENSION' ? t.duplicate :
          state.error === 'PROJECT_CHANGED' ? t.changed : state.error === 'PROJECT_RECOVERY_REQUIRED' ? t.recovery : t.error;
  const close = async () => { await connection.cancel(); if (mounted.current) onClose(); };
  return <Modal contentLabel={t.title} className={reviewStyles.frame} onRequestClose={() => { void close(); }}>
    <div className={`${reviewStyles.body} ${styles.developmentBody} ${styles.developmentFeedbackBody}`}>
      <p>{t.intro}</p>
      {state.environment && <p>{t.tools}: {formatBuildBytes(state.environment.payloadBytes)} · {t.download}: {
        formatBuildBytes((state.environment.toolDownloadBytes ?? 0) + (state.environment.additionalRuntimeDownloadBytes ?? 0))} · {t.cache}: {formatBuildBytes(state.environment.cacheBytes)}
        {state.environment.kind === 'on-demand' && <><br />{t.temporary}: {formatBuildBytes(state.environment.temporaryDiskBytes)}</>}</p>}
      {state.environment?.kind === 'on-demand' && state.environment.cacheBytes > 0 && !candidate &&
        <button type="button" disabled={disabled} onClick={() => { void connection.clearTools(); }}>{t.clearTools}</button>}
      {!candidate && phase !== 'added' && <form className={styles.githubSourceForm} onSubmit={event => {
        event.preventDefault(); void connection.inspect(repository, ref);
      }}>
        <label>{t.repository}<input type="text" value={repository} maxLength={512} placeholder="owner/repo"
          disabled={disabled} onChange={event => setRepository(event.target.value)} /></label>
        <label>{t.ref}<input type="text" value={ref} maxLength={128} placeholder="HEAD"
          disabled={disabled} onChange={event => setRef(event.target.value)} /></label>
        <p>{t.refHint}</p>
        <button type="submit" disabled={disabled || !repository.trim()}>{t.inspect}</button>
      </form>}
      {busy && <p role="status">{t[phase]}</p>}
      {state.error && <p role="alert">{message} <code>{state.error}</code></p>}
      {state.diagnostics?.length > 0 && <ul>{state.diagnostics.map(({code, file, line, column}, index) =>
        <li key={index}><code>{`${file}:${line}:${column} (${code})`}</code></li>)}</ul>}
      {candidate && <ul className="twextsec-rows"><ExtensionRow metadata={candidate.metadata} ids={[candidate.id]}
        locale={locale} previewCache={null} details={<div className={styles.developmentPath}>
          <p>{candidate.source.repository}</p><p>{t.sandboxed}</p>
          {candidate.buildRecord && <p>{t.buildRecord}</p>}
          <p>{t.revision}: <code>{candidate.source.commit}</code></p>
        </div>}>
        <details className={styles.developmentPath}><summary>{t.details}</summary><code>{candidate.sha256}</code>
          {candidate.measurements && <div><p>{t.measurements}</p><dl>
            {['inputBytes', 'outputBytes', 'payloadBytes', 'toolDownloadBytes', 'elapsedMs'].filter(name => candidate.measurements[name] !== undefined).map(name =>
              <React.Fragment key={name}><dt>{({inputBytes: t.input, outputBytes: t.output, payloadBytes: t.shared,
                toolDownloadBytes: t.download, elapsedMs: t.elapsed})[name]}</dt>
                <dd>{name === 'elapsedMs' ? `${candidate.measurements[name]} ms` : formatBuildBytes(candidate.measurements[name] +
                  (name === 'toolDownloadBytes' ? candidate.measurements.additionalRuntimeDownloadBytes ?? 0 : 0))}</dd></React.Fragment>)}
          </dl></div>}
        </details>
      </ExtensionRow></ul>}
      {phase === 'added' && <p role="status">{t.added}</p>}
      <div className="twextsec-actions">
        {phase === 'ready' && <><button type="button" onClick={() => { void connection.cancel(); }}>{t.back}</button>
          <button type="button" onClick={() => { void connection.add(); }}>{t.add}</button></>}
        {busy && <button type="button" disabled={phase === 'cancelling'} onClick={() => { void connection.cancel(); }}>{t.cancel}</button>}
        <button type="button" onClick={() => { void close(); }}>{t.close}</button>
      </div>
    </div>
  </Modal>;
}
