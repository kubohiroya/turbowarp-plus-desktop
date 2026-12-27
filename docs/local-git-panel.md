# ローカル Git パネルの書き込み

Desktop は Electron 45.8.2 の File System Access で、作品フォルダ内の Git 管理情報への書き込みを制限します。保護は Electron 側で行い、利用者による設定は不要です。Electron の固定先を変えるときは、[プログラムからの書き込みに対する規則](https://github.com/electron/electron/blob/v45.8.2/shell/browser/file_system_access/file_system_access_permission_context.cc#L375-L391) とテストの両方を確認します。

## 確かめること

- 実際の Plus Editor のオリジン `tw-editor://./` に、使い捨てフォルダの読み書き権限を渡します。
- テスト専用の `.git` に置いた `config` と `hooks/`、`modules/`、`objects/info/` のテスト用ファイルに書き込み用ハンドルを取得できず、内容が変わらないことを確認します。
- `MERGE_HEAD`、`MERGE_MSG`、`MERGE_MODE`、`ORIG_HEAD`、`HEAD`、`index`、`refs/heads/`、`refs/tw-plus/rebase/`、`objects/ab/` での作成・書き込み・読み戻し・削除を確認します。
- Git CLI で作ったリポジトリを「ファイル」から開き、ローカル Git パネルで外部変更した README を選んでコミットし、ブランチを作って切り替えます。Git CLI でコミットの説明、作者、内容、現在のブランチ、作業ツリー、`git fsck --strict` の結果と `.git/config` が変わっていないことを確認します。
- GitHub のリモートを加え、「書き出し・公開」の「GitHub のページを開く…」に作品のページが並ぶこと、リンクが Desktop の窓ではなく既定のブラウザーへ渡ることを確認します。ブラウザーは起動せず、渡された URL を照合します。

Git パネルの最終確認時刻を記録する `.git/tw-plus-remote-check.json` も保護対象です。同期には、この任意ファイルの保存が拒否されても参照の更新を完了できる Git パネルが必要です。切り戻し時は配布を停止し、同じ保護検査に合格する版に戻します。

## 実行

`npm run webpack:plus` で、`config/plus-renderer.json` が固定する Plus Editor から Plus renderer をビルドしておきます。Playwright は固定した Plus Editor のものを使います。開発用ビルドの macOS ジョブでも同じ検査を実行します。

```sh
TW_PLUS_TEST_EDITOR_CHECKOUT=/absolute/path/to/editor npm run test:macos:local-git
```

- ウィンドウは表示せず（`test/editor-popouts-app.js`）、OS のマウスやキーボードも使いません。フォルダは CDP の `Input.dispatchDragEvent` でドロップして渡し、ディレクトリの選択画面の代わりにその結果を返します。
- `TW_PLUS_DESKTOP_GIT_CLIENT_ID` には、`EditorPreload.localGit` を有効にするためだけの仮の値を渡します。GitHub には接続しません。
- 検査の Git CLI は `GIT_OPTIONAL_LOCKS=0` で動かします。`git status` は、作業ツリーの更新時刻が index の記録と違うと `.git/index` を書き直します。パネルの操作中にこれが起きると、パネルは外で状態が変わったと判断して操作を中止します（意図した挙動です）。
