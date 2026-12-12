# 実行時診断からVS Codeでソースを開く

関連: [Security Dialog #106](https://github.com/kubohiroya/turbowarp-extension-security-dialog/issues/106)の受け入れ基準3、[Desktop #68](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/68)。root読取り境界修正 `445e852` に依存する。2026-12-12 JST着手。

## 導入と動作

指定IDEで開く方針に従い、最初の接続先をVS Codeとする。`config/feature-flags.js` の `localExtensionSourceNavigation` は起動時固定、既定OFF。`TW_PLUS_DESKTOP_EXTENSION_SOURCE_NAVIGATION=1` を設定してDesktopを再起動すると、Plus rendererでのみ有効になる。標準rendererとMac App Store版では有効にしない。

既知のインストール先に実行可能なVS Codeが存在する場合、共有の開発UIに既存の「ソースを開く」操作を接続する。適用済みbuildの実行時エラーからsource mapで得たファイル・行・列を、ユーザーのクリックで開く。IDEを検出できない場合とフラグOFF時は操作を渡さない。起動失敗はsessionに既存の利用不可エラーを表示する。

- macOS: `/Applications/Visual Studio Code.app`、またはホームの `Applications/Visual Studio Code.app`。
- Windows: `LOCALAPPDATA/Programs/Microsoft VS Code/Code.exe`、または `ProgramFiles/Microsoft VS Code/Code.exe`。
- Linux: `/usr/bin/code`、`/usr/local/bin/code`、`/usr/share/code/bin/code`、`/snap/bin/code`。

VS Codeの[CLI仕様](https://code.visualstudio.com/docs/configure/command-line)に従い、実行アプリと `--reuse-window --goto` を固定する。ファイル・行・列は単一の引数とし、`execFile` の `shell:false` を使う。診断からcommand、追加引数、URIやPATH上の実行アプリを受け取らない。任意IDEのパス設定は今回追加しない。

## 境界と受け入れ

- [x] rendererは表示中の最新診断と完全一致する位置だけを渡す。別buildに移った後の古い起動失敗で、新しいsession表示を上書きしない。
- [x] mainはwindowごとのsessionと適用済みbuild SHA、検証済みsource map内の相対sourceを照合する。絶対パス、URL、command、相対逸脱、異常座標を拒否する。
- [x] 選択rootのidentity、通常ファイル、canonical path、symlink／hardlink、1 MiB上限を確認し、待機中にsessionが停止した場合は起動しない。
- [x] root差替え・sourceの消失／symlink化を拒否し、rawなファイルシステムエラーやIDEのstderrをUIに渡さない。
- [x] 既定OFF、明示的な `1`、標準renderer、MAS版を検証した。
- [x] macOS／Windows／Linuxの起動引数を記録用executorで検証した。実Electron 43.8.4では非表示・非focusのsandboxed windowから実IPCを通し、所有windowだけが記録用IDE接続先へ到達することを確認した。VS CodeやOS入力は使っていない。

関連Node検証は49件成功、専用compiler環境を要する既存2件はskip。実Electron IPCは1件成功、失敗／skipなし。JS／JSX構文とdiffも確認する。既存のCIへ対象テストを接続し、D3検証appのoverlayには新しいmain moduleも含める。CI実行結果は公開後に別途確認する。

## 残件と切り戻し

今回開くのは現在のsourceファイルであり、ビルド時のimmutable snapshotではない。ビルド後に編集した場合は行番号がずれる可能性がある。適用済みbuildを持たないコンパイル失敗の位置への移動は、失敗したsource世代の識別契約と共有UIの接続が必要で、別差分として残す。#106の基準3全体や#68全体を完了とはしない。

切り戻しは `TW_PLUS_DESKTOP_EXTENSION_SOURCE_NAVIGATION` を解除するか `0` にして再起動する。診断表示・watch・sandbox実行は引き続き使える。変更自体は本差分のrevertで戻せる。作品やsourceを変更・削除する処理はない。
