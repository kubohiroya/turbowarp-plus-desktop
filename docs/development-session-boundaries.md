# 開発sessionのroot・window・診断境界の回帰検証

関連: [Desktop #68](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/68)の受け入れ基準7、[Security Dialog #106](https://github.com/kubohiroya/turbowarp-extension-security-dialog/issues/106)。2026-12-12 JST、main `4608c0ef455fff310cbe55aefa18f4a4f5518492` から着手。

## 見つかった問題と変更

完成ビルドとTypeScript sourceのsnapshot読取りは、最初と最後に選択rootのdevice/inodeを照合していた。途中で別の通常ディレクトリへ差し替わると、最終的には境界エラーになる一方、置換先のファイル本文を先に読んでいた。

実ファイルを使った回帰検証で、完成ビルドの置換先を4回、sourceの置換先をタイミング別に3回／1回読んでから拒否することを再現した。読取りで得た候補を正常成果物として公開する問題や、置換先のコードを実行する問題を確認したという意味ではない。

既存の上限付きファイル読取りに、ファイルを開いてinodeを照合した後、本文を読む直前のroot再検査を追加した。完成ビルドとsource snapshotの両方が、最初に選択したrootのidentityを渡す。既存のファイル／symlink／hardlink検査、snapshot終了時のroot／dist検査、hash／世代管理とhandle解放は維持する。新しい能力、実行方式、権限、renderer固定や起動フラグは追加しない。

## 受け入れと証拠

- [x] root差替えの4タイミングで、置換先の本文読取りが0回になり、境界エラーになる。
- [x] 監視中の通常ディレクトリ／symlink差替えで自動更新を停止する。置換先のbuildを配信せず、前の候補bytesを保持し、再開を拒否する。
- [x] 別の有効なEditor windowで得たsession tokenを利用しても、所有windowの許可・停止・診断・状態変更を操作できない。
- [x] 診断のURL／絶対パス／相対逸脱／command形式、異常座標、別build／map／tokenを拒否する。`[external]`をソース位置にしない。
- [x] 停止・navigation・crash・破棄後のtokenと適用mapを再利用できない。
- [x] 固定Electron 43.8.4の実mainFrame IPCで別window token拒否、root差替え停止、異常診断拒否、navigation後の失効を確認した。2 windowは非表示・非focus、sandboxとcontextIsolationが有効。OS入力は使っていない。

既存を含むNode検証は29件成功、専用compiler環境を要する既存2件はskip。実Electron IPCの検証は1件成功、失敗／skipなし。新しいテストはwatchの実ハンドラーと実ファイルを用い、Electronケースはrendererとの実transportも通す。フォルダ選択・開始同意はfixtureで、OSの選択画面やVM／Loader／実製品renderer全体の再検証とは区別する。compilerの隔離方式とpayloadは今回変更していない。

```sh
node --test test/local-extension-development.test.js test/local-extension-source-build.test.js
TW_PLUS_BOUNDARY_ELECTRON=/absolute/path/to/the-pinned/Electron \
node --test test/development-boundary-ipc.test.js
```

`Desktop development artifacts`の既存macOS jobにも実IPC検証を接続する。固定済みElectron packageのinstallerで検証runtimeを用意し、通常のアプリ配布物とは別の一時profileで実行する。ここに記したCI接続は準備済みで、未実行のCI成功を記録していない。

## 残件と切り戻し

診断からソース編集へ戻るcallbackの製品接続は次の差分とする。本検証だけで#68や#106の全受け入れを完了とはしない。ここで確認したroot再検査とwindow／session境界を、その接続でも使う。

切り戻しはこの変更のrevert。読取り直前の再検査がなくなるため、差替えから最終境界検査までに置換先を読む旧動作に戻る。必要なら `TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD=0` を明示して再起動しsource buildを停止する。完成ビルド監視を止める場合は対象sessionを停止する。作品・source・前回の正常成果物は削除しない。
