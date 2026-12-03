import React from 'react';
import Modal from 'scratch-gui/src/components/modal/modal.jsx';
import {parseExtensionMetadata} from '@kubohiroya/turbowarp-extension-security-dialog';
import * as SecurityComponents from '@kubohiroya/turbowarp-extension-security-dialog/react';
import reviewStyles from '@kubohiroya/turbowarp-extension-security-dialog/project-review.css';
import styles from './desktop-settings-menu.css';
import {formatBuildBytes} from './source-build-feedback.mjs';

const {ExtensionRow} = SecurityComponents;
const BuildFeedbackContext = React.createContext(null);
const sharedDevelopmentView = components => typeof components.ExtensionDevelopment === 'function' ?
  components.ExtensionDevelopment : null;

const messages = locale => locale.startsWith('ja') ? {
  title: '拡張ブロックの開発フォルダ',
  intro: 'チェックしたフォルダの完成ビルドを、この作品に自動で反映します。チェックを外すと、最後に読み込んだ版で動作を続けます。',
  folder: '開発フォルダ', add: '開発フォルダを追加…', remove: '一覧から外す', close: '閉じる',
  addSource: 'TypeScript ソースを自動ビルドするフォルダを追加…',
  sourceMode: 'Desktop でソースを自動ビルド', cancelAdd: '追加をキャンセル',
  buildDiagnostic: 'ソースのビルドエラー',
  measurements: '前回の正常ビルドの計測値',
  measurementLabels: {payloadBytes: '共有ビルドツール（拡張間で共有）', additionalRuntimeDownloadBytes: '追加実行環境の取得',
    toolDownloadBytes: '共有ツールの取得',
    inputBytes: '入力', outputBytes: '出力', cacheBytes: 'ビルドのキャッシュ', temporaryDiskBytes: 'ビルドの一時ファイル',
    sampledPeakResidentBytes: '観測した最大メモリー使用量', elapsedMs: 'ビルド時間'},
  empty: '開発フォルダが登録されていません。',
  applied: '適用中のビルド', runtimeError: '拡張ブロックの実行エラー', waiting: '整合性を確認できる完成ビルドを待っています。'
} : {
  title: 'Extension Development Folders',
  intro: 'Checked folders update this project automatically after a completed build. Uncheck a folder to keep running its last loaded build.',
  folder: 'Development folder', add: 'Add Development Folder…', remove: 'Remove from list', close: 'Close',
  addSource: 'Add Folder and Build TypeScript Automatically…',
  sourceMode: 'Desktop builds source automatically', cancelAdd: 'Cancel Adding Folder',
  buildDiagnostic: 'Source build error',
  measurements: 'Last successful build measurements',
  measurementLabels: {payloadBytes: 'Shared build tools (shared across extensions)', additionalRuntimeDownloadBytes: 'Additional runtime download',
    toolDownloadBytes: 'Shared tool download',
    inputBytes: 'Input', outputBytes: 'Output', cacheBytes: 'Build cache', temporaryDiskBytes: 'Build temporary files',
    sampledPeakResidentBytes: 'Largest observed memory use', elapsedMs: 'Build time'},
  empty: 'No development folders are registered.',
  applied: 'Active build', runtimeError: 'Extension block runtime error', waiting: 'Waiting for a complete and verified build.'
};

const addonMessages = locale => locale.startsWith('ja') ? {
  title: 'エディタアドオンの開発フォルダ',
  intro: 'チェックを入れたフォルダの新しいビルドを読み込みます。再読み込みが必要な変更は一覧に表示します。',
  startup: 'エディターの起動時に反映', pending: '作品を保存してからエディターを再読み込みすると反映されます。',
  applied: '適用中のビルド',
  formats: {turbowarp: 'TurboWarp 形式', plus: 'Plus Editor 追加機能パッケージ'}
} : {
  title: 'Editor Add-on Development Folders',
  intro: 'New builds are loaded from checked folders. The list shows changes that require reloading the editor.',
  startup: 'Applied on editor startup', pending: 'Save your project and reload the editor to apply this change.',
  applied: 'Active build',
  formats: {turbowarp: 'TurboWarp format', plus: 'Plus Editor add-on package'}
};

function SourceBuildFeedback ({session, text}) {
  if (!(session.buildError && session.buildDiagnostics?.length) && !(session.mode === 'source' && session.measurements)) return null;
  return <div className={styles.developmentPath}>
    {session.buildError && session.buildDiagnostics?.length > 0 && <div>
      <p>{text.buildDiagnostic}</p>
      <ul aria-label={text.buildDiagnostic}>
        {session.buildDiagnostics.map(({code, file, line, column}, index) => <li key={index}>
          <code>{`${file}:${line}:${column} (${code})`}</code>
        </li>)}
      </ul>
    </div>}
    {session.mode === 'source' && session.measurements && <details>
      <summary>{text.measurements}</summary>
      <dl>
        {Object.entries(text.measurementLabels).filter(([name]) => session.measurements[name] !== undefined).map(([name, label]) =>
          <React.Fragment key={name}>
            <dt>{label}</dt>
            <dd>{name === 'elapsedMs' ? `${session.measurements[name]} ms` : formatBuildBytes(session.measurements[name])}</dd>
          </React.Fragment>)}
      </dl>
    </details>}
  </div>;
}

function DevelopmentRow ({session, locale, text, errorText, onToggle, onRemove, renderSettings}) {
  const {name, description, descriptions, author, license, version} = session.metadata ?? parseExtensionMetadata(session.sourceHeader);
  const {diagnostic} = session;
  return <ExtensionRow
    metadata={{name, description, descriptions, author, license, version}}
    ids={[session.id]}
    locale={locale}
    previewCache={null}
    pick={{checked: session.enabled, disabled: session.busy || Boolean(session.unavailable) || session.removing, onToggle: () => onToggle(session.token, !session.enabled)}}
    details={<div className={styles.developmentPath}>
      {session.mode === 'source' && <span>{text.sourceMode}</span>}
      {session.format && <span>{text.formats[session.format]}</span>}
      <strong>{text.folder}</strong>
      <code>{session.directory}</code>
      {session.activation === 'startup' && <span>{text.startup}</span>}
      {session.appliedDigest && <span>{text.applied} <code title={session.appliedDigest}>{session.appliedDigest.slice(0, 12)}</code></span>}
      {session.reloadRequired && <span role="status">{text.pending}</span>}
      {session.enabled && session.waiting && <span role="status">{text.waiting}</span>}
    </div>}
  >
    {session.buildError && <p className="twextsec-failed" role="status">{errorText(session.buildError)}</p>}
    {session.error && <p className="twextsec-failed" role="alert">{errorText(session.error)}</p>}
    {diagnostic && <p className="twextsec-failed" role="status">
      {text.runtimeError} <code>{`${diagnostic.file}:${diagnostic.line}:${diagnostic.column}`}</code>
    </p>}
    <SourceBuildFeedback {...{session, text}} />
    {renderSettings?.(session)}
    <div className="twextsec-actions">
      <button type="button" onClick={() => onRemove(session.token)} disabled={session.busy || session.removing}>{text.remove}</button>
    </div>
  </ExtensionRow>;
}

const ExtensionFrame = ({title, onCancel, children}) => {
  const feedback = React.useContext(BuildFeedbackContext);
  const sessions = feedback?.sessions.filter(session => session.mode === 'source' &&
    (session.measurements || (session.buildError && session.buildDiagnostics?.length))) ?? [];
  const errorDiagnostics = feedback?.error ? feedback.errorDiagnostics ?? [] : [];
  const text = messages(feedback?.locale ?? 'en');
  return <Modal contentLabel={title} className={reviewStyles.frame} onRequestClose={onCancel}>
    <div className={`${reviewStyles.body} ${styles.developmentBody} ${sessions.length || errorDiagnostics.length ? styles.developmentFeedbackBody : ''}`}>
      {children}
      <SourceBuildFeedback session={{buildError: feedback?.error, buildDiagnostics: errorDiagnostics}} text={text} />
      {sessions.map(session => <section key={session.token} data-feedback-session={session.token}>
        <h3>{session.id}</h3>
        <p>{text.folder}: <code>{session.directory}</code></p>
        <SourceBuildFeedback {...{session, text}} />
      </section>)}
    </div>
  </Modal>;
};

export function LocalExtensionDevelopmentDialog ({locale, sessions, error, errorDiagnostics = [], errorText, adding, onClose, onAdd, onCancelAdd, sourceBuild, onToggle, onRemove, kind, renderSettings}) {
  const DevelopmentView = sharedDevelopmentView(SecurityComponents);
  if (kind !== 'addon' && DevelopmentView) return <BuildFeedbackContext.Provider value={{sessions, locale, error, errorDiagnostics}}><DevelopmentView
    capabilities={{localDevelopment: true, sourceBuild: sourceBuild === true}}
    sessions={sessions.map(session => ({...session, execution: 'sandboxed'}))}
    {...{locale, error, adding, onClose, onAdd, onCancelAdd, onToggle, onRemove}}
    DialogFrame={ExtensionFrame}
  /></BuildFeedbackContext.Provider>;
  const text = {...messages(locale), ...(kind === 'addon' && addonMessages(locale))};
  return <Modal contentLabel={text.title} className={reviewStyles.frame} onRequestClose={onClose}>
    <div className={`${reviewStyles.body} ${styles.developmentBody}`}>
      <div className={`twextsec-review ${styles.developmentReview}`}>
        <div className={styles.developmentRows}>
          <p className="twextsec-intro">{text.intro}</p>
          {error && <p className="twextsec-failed" role="alert">{error}</p>}
          <SourceBuildFeedback session={{buildError: error, buildDiagnostics: errorDiagnostics}} text={text} />
          {sessions.length === 0 ? <p>{text.empty}</p> : <ul className="twextsec-rows">
            {sessions.map(session => <DevelopmentRow key={session.token} {...{session, locale, text, errorText, onToggle, onRemove, renderSettings}} />)}
          </ul>}
        </div>
        <div className={`twextsec-actions ${styles.developmentActions}`}>
          <button type="button" onClick={() => onAdd('artifact')} disabled={adding}>{text.add}</button>
          {sourceBuild && <button type="button" onClick={() => onAdd('source')} disabled={adding}>{text.addSource}</button>}
          {adding && onCancelAdd && <button type="button" onClick={onCancelAdd}>{text.cancelAdd}</button>}
          <button type="button" onClick={onClose} disabled={adding}>{text.close}</button>
        </div>
      </div>
    </div>
  </Modal>;
}
