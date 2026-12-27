const {ipcRenderer} = require('electron');

const byId = id => document.getElementById(id);
const text = (id, value) => { byId(id).textContent = value; };
const choose = choice => ipcRenderer.send('publication-choice', choice);

ipcRenderer.once('publication-summary', (_event, {intent, login, ja}) => {
  const l = (jp, en) => ja ? jp : en;
  const {base, commitOid, stackParent, issue} = intent;
  const merging = intent.goal === 'merge';
  const target = stackParent ? stackParent.targetBase : base;
  document.documentElement.lang = l('ja', 'en');
  text('repository', intent.remote.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''));
  text('account', '@' + login);
  text('heading', merging ? l('PR を作成し、自動マージを許可しますか？', 'Create a PR and allow automatic merge?') :
    l('GitHub で変更を提案しますか？', 'Send changes to GitHub and create a PR?'));
  text('push', l('専用ブランチに送信', 'Push to a PR branch'));
  text('commit', commitOid.slice(0, 8));
  text('pull', stackParent ? l('子 PR を作成', 'Stack a PR') : l('PR を作成', 'Create a PR'));
  text('target', stackParent ? l('親 PR #', 'On PR #') + stackParent.number :
    l('提案先 ', 'Into ') + base);
  byId('merge').toggleAttribute('hidden', !merging);
  byId('lock').toggleAttribute('hidden', merging);
  text('result', merging ? l('条件成立後にマージ', 'Automatic merge') : l('マージしない', 'No merge'));
  text('effect', merging ? l(target + ' に反映', 'Update ' + target) :
    l(target + ' は変わりません', target + ' stays unchanged'));
  if (merging) {
    byId('outcome').classList.add('automatic');
    byId('conditions').hidden = false;
    text('conditions', stackParent ?
      l('親を含む下位の PR がすべてマージされ、差分が同じで、新しい CI と必要なレビューが通ると自動で反映します。',
        'After all lower PRs merge, the diff must match and fresh checks and required reviews must pass.') :
      l('GitHub の必須チェックとレビューの条件を満たすと、再確認なしで反映します。',
        'Once required checks and reviews pass, the PR merges without another prompt.'));
  }
  if (merging && intent.allowNoChecks) {
    byId('warning').hidden = false;
    text('warning', l('注意　CI の実行がない場合もマージを許可します。', 'Warning: allow merge even when no checks run.'));
  }
  if (issue) {
    const actions = ['number' in issue ? l('Issue を関連付け', 'Link issue') + ' #' + issue.number :
      l('新規 Issue を作成', 'Create an issue')];
    if (issue.closeAfterMerge) actions.push(l('マージ後に Issue を閉じる', 'Close issue after merge'));
    text('issue-actions', actions.join(' → '));
  }
  text('pr-label', l('GitHub に掲載するタイトルと本文', 'Title and description on GitHub'));
  text('title', intent.title);
  text('description', intent.body);
  if (issue) {
    byId('issue').hidden = false;
    const existing = 'number' in issue;
    text('issue-label', existing ? l('関連付ける Issue', 'Link issue') : l('新しい Issue も作成', 'Also create an issue'));
    text('issue-title', existing ? '#' + issue.number : issue.title);
    if (!existing) text('issue-body', issue.body);
  }
  text('more', l('技術情報（ブランチ名・コミット ID）', 'Technical details (branches and commit IDs)'));
  const ref = (name, value) => {
    const dt = document.createElement('dt');
    dt.textContent = name;
    const dd = document.createElement('dd');
    dd.textContent = value;
    byId('refs').append(dt, dd);
  };
  ref(l('リポジトリ', 'Repository'), intent.remote);
  ref(l('送信ブランチ', 'Push branch'), intent.head);
  ref(l('送信コミット', 'Commit'), commitOid);
  ref(l('提案先', 'Base branch'), base);
  ref(l('基準コミット', 'Base commit'), intent.baseOid);
  if (stackParent) {
    ref(l('最終反映先', 'Stack target'), target);
    if (stackParent.stackNumber) ref(l('スタック', 'Stack'), '#' + stackParent.stackNumber);
  }
  const persist = byId('persist');
  persist.checked = false;
  text('save', l('この公開の記録を暗号化して端末に保存する', 'Save an encrypted record of this publication on this device'));
  const describe = () => {
    text('hint', persist.checked ?
      l('再起動後も再開できます。アカウント名・公開内容・進捗の保存に OS の鍵（Mac はキーチェーン）を使います。',
        'Resume after quitting. The OS key store (Keychain on Mac) protects your account name, content and progress.') :
      l('メモリーのみ。終了時に進捗は消えます。公開記録にキーチェーンは使いません。',
        'Memory only. Progress is lost on quit. No key store access for this record.'));
  };
  describe();
  persist.addEventListener('change', describe);
  text('cancel', l('キャンセル', 'Cancel'));
  text('approve', merging ? l('作成して自動マージを許可', 'Create and allow auto-merge') :
    issue && !('number' in issue) ? l('Issue と PR を作成', 'Create issue and PR') : l('送信して PR を作成', 'Send and create PR'));
  byId('cancel').addEventListener('click', () => choose('cancel'));
  byId('approve').addEventListener('click', event => {
    if (event.isTrusted) choose(persist.checked ? 'encrypted' : 'memory');
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') choose('cancel'); });
  byId('approve').disabled = false;
  byId('cancel').focus();
});
