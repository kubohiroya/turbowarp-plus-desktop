# 拡張開発UIを共有パッケージへ接続する準備

関連: [Security Dialog #106](https://github.com/kubohiroya/turbowarp-extension-security-dialog/issues/106)、[Desktop #68](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/68)。ブランチ: `refactor/extensions/shared-development-ui`、base: `d3a1fb6`。

`local-extension-development-dialog.jsx`は、互換なsecurity-dialogの`./react`が`ExtensionDevelopment`を提供するとき、拡張ブロックの画面を共有UIへ渡します。引数のsession snapshotと既存の開始・停止・接続解除・取消コールバックを使い、ファイル監視、IPC、承認、ビルド、Loaderへの反映は変更しません。現行controllerが扱う実行方式はサンドボックスなので、その事実だけを表示へ渡します。

旧版の共有パッケージには新exportがないため、その場合は既存のダイアログを維持します。アドオン画面も従来のダイアログのままです。版の固定値や起動フラグを今回変更していないため、この差分だけで製品の表示が切り替わるとは扱いません。

## 受け入れ基準と検証

- [x] 新exportがあるときだけ共有UIへ渡し、既存のModalをフレームにする。
- [x] session・開始・停止・取消・接続解除の引数を既存controllerへそのまま渡す。
- [x] 旧共有版では既存UI、アドオンでは既存画面を維持する。
- [x] 共有UI側のヘッドレス9件で実アダプターファイルをbundleして確認。ModalとCSS Modulesはfixtureのため、実製品rendererの検証とは区別する。
- [x] `node --test test/local-extension-development.test.js` の既存8件が成功。承認前のbuild停止、取消、sessionごとの独立、source mapの適用版照合、古い世代の拒否を維持する。
- [x] 新共有UIを含む公開版、Editor固定依存、Desktop固定rendererを一致させた製品ビルド・統合検証。2026-11-29の検証記録を下記に記載。

共有UI側の検証コマンド:

```sh
TWEXTSEC_DESKTOP_SOURCE=/absolute/path/to/this-checkout \
node --test --test-timeout=45000 test/extension-development.browser.ts
```

共有UIを含む版の公開→Editorの依存固定→Desktopのrenderer固定・ビルドの順に製品へ反映します。公開や固定先の変更はこのローカル準備には含めません。通常検証はヘッドレスとし、実OSのフォルダ選択や画面付きElectronは別の明示依頼がある場合だけ行います。

## 運用ログと切り戻し

- 2026-11-28 JST start: 最新mainの既存UIとcontroller契約を確認し、別worktreeで最小アダプターを準備。
- done: 共有UI込み9件と既存controller8件が成功。既存アドオンと旧共有パッケージへの互換を確認。
- done（2026-11-29のローカル候補）: 共有UIの公開版と固定rendererを使う製品統合。UIの文言・状態表示の本体はsecurity-dialogが所有する。公開操作と配布は別の承認範囲とする。

アダプターをrevertすれば既存ダイアログへ戻ります。製品固定を変更した後は、対応するEditor/rendererも直前版へ戻します。開発フォルダ、作品、正常ビルドやsessionの承認形式は変更しません。

## 公開版を使う製品rendererの検証

2026-11-29 JST start: Security Dialog #106の製品結線を、最新Desktop main `729bfba62a04057a782b194247bad358ea0cc62d` から再開する。Plus Editorの配布元mainを照合し、固定先を `32f895326620ffb89766847300ff90f753a29658` から `4845e4c275ce3a0a253085ea345d8a850f56005e` へ更新する。公開依存はSecurity Dialog 0.15.1、Editor Test 0.6.0、Workbench 0.50.0。GUIは `ee8b44bfc8a40aa9afd62e459c6801216d7d01eb`、VMは `bf7040f667a15bd93b0149085311bd1655a9af1a` を使用する。

依存パッケージのローカル修正は重ねず、通常の `npm run webpack:plus -- <Plus Editor checkout> <GUI checkout>` でrendererを作る。build-infoのDesktop／Plus Editor／GUI／VMと依存表記を照合し、既存のヘッドレス統合テストを共有UIの公開ラベル・適用済みdigest・テスト結果のbuild表示へ合わせる。Desktopの監視・IPC・承認・ビルド・Loaderの実装は本差分で変更しない。mainに追加されたソースビルド診断・計測表示とGitHubソースjob APIも保持する。

受け入れ基準は、2フォルダの独立更新・停止／再開、完成前のビルドで前版を維持、不互換opcodeの拒否と復旧、未保存作品の保持、実行時診断のTypeScript座標、同じScratchテストの修正前失敗と修正後成功を、実rendererと既存IPCハンドラーを使って確認すること。OSのフォルダ選択・同意入力はfixtureであり、実OS画面・実入力・画面付きElectronの確認とは区別する。内蔵コンパイラーのホスト分離と配布payloadの検証も、外部Vite監視の結果では代替しない。

done: 通常rendererビルドと出所・依存表記の照合、対象単体24件、実rendererのヘッドレス統合1件が成功。専用環境を要するホスト分離・配布compilerの2件はskip。統合では上記受け入れ基準を確認し、runtime例外は `src/extension.ts:37:43` に対応した。同じScratch assertionは `Wrong, Scratch!` で失敗し、`Hello, Scratch!` で成功した。TypeScript書込みから更新検出までのローカル1サンプルは601msであり、一般的な性能値とは扱わない。

切り戻しはこの固定更新をrevertして直前のPlus Editor `32f895326620ffb89766847300ff90f753a29658` でrendererを再ビルドする。作品・開発フォルダ・正常成果物を保持する。GitHub版導入や全診断のソース移動など、Security Dialog #106全体の完了を本検証だけで宣言しない。

## ソースビルドの診断・計測値（PR #81のmain追従）

共有UI 0.15.0／0.15.1のsession契約は、ビルド失敗と実行時診断を扱う一方、`buildDiagnostics`／`measurements`の表示を持たない。Desktopは既存の`DialogFrame`接続で、拡張ID・フォルダに対応した補足表示を添える。共有UIの内部DOMや承認・実行APIを変更しない。従来画面と補足表示は同じfeedback componentを使う。

frameへの状態はReact contextで渡し、component identityを維持する。計測値更新でModalの再作成や展開状態の喪失を起こさず、表示が縦に長い場合はスクロールできる。artifact／addonの既存経路とEditor/SDKの固定値は保持する。将来共有UIへ同じ表示を統合するときは、重複表示を避ける接続を改めて検証する。

初回追加でまだsessionがない場合の構文エラーも、既存DialogFrameでエラー説明に続けて相対座標を表示する。再開失敗は停止中sessionの補足欄へ表示する。初回追加のerrorを消したときは、古い診断が状態に残っていても表示しない。新しいIPCや共有SDKの変更は追加しない。

Node 26の対象13件と、公開0.14.0／0.15.0／0.15.1による日英6ケース・headless browser12ケースは成功した。[互換性証跡](evidence/source-build-feedback-main-compatibility.json)を参照。画面付きElectron、実OSのフォルダ選択、製品renderer全体の受け入れをこのfixture検証で代替しない。
