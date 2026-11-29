# ソースビルドの既定ONと残課題の受け入れ

2026-11-29 JSTの公開準備時点の記録。公開・CI・統合後の結果は両Issueの運用ログへ追記する。

対象はDesktop #67／Toolchain #103。2026-11-29 JSTの「既定オンにし、残課題実施」に沿う。`feat/extensions/source-build-default-on`はmain `550cb32`から着手し、並行更新のmain `b1e11e5`へ載せ替えた。最新Editor固定`4845e4c`、Code Views 0.30.0／Workbench 0.50.0、GUI／VM固定を保持する。Loader 0.18.0導入後のEditor固定更新は、公開・CI・実merge SHAの確認後に行う。

## 起動と切り戻し

`config/feature-flags.js`の`githubExtensionSourceBuild`は、Plus rendererかつローカルソースビルドが有効な場合に既定ON。環境変数が未設定・空・`1`なら有効、**`TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0`なら停止**する。標準renderer、親機能停止、未対応OS／MAS、欠損・改変されたcompiler payloadには能力を公開しない。取得・compile・作品追加・実行は利用者の操作と既存の承認経路に従う。

切り戻しは上記の`0`を明示して再起動する。未設定に戻す操作は有効化になるため停止に使わない。全ソースビルドは`TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD=0`で止められる。必要なら今回差分をrevertする。保存済みSB3、source、正常成果物を残し、schema 2作品は対応Loaderで保持する。旧readerで上書き保存して記録を削除しない。

## 受け入れ結果

- [x] 起動条件8通り、固定トップフレーム、容量API、取消・期限・global上限、回数上限の秘匿した応答。broker 10件・能力拒否1件が成功。
- [x] 取得前の共有ツール／追加download／保存source cache表示。遅い容量応答が候補を戻さないこと、receipt差替えの拒否、標準rendererのmodule graphを含むcontroller 12件が成功。
- [x] 公開Loader 0.17.0と候補0.18.0の追加・拒否・取消・rollback各4ケース、日英・大小画面のheadless browser各18ケースが成功。VM／IPC／Modal／CSS Modulesはfixture。
- [x] macOS arm64の実同梱Electron 43.8.4／compiler隔離検査7件がfail/skip 0。監視processの同期起動拒否時にもworker・timerを片付ける修正後、新しい拒否回帰と実隔離の2件が成功。通常のNode 24/26 matrixは設けず、Node 26を基準とする。
- [x] 実GitHub取得→実renderer／preload／IPC→隔離compile→実VMの拒否・許可→SB3保存が成功。JS hashは`6c77149bb4d28879c64bf98c12a9110afba1887bbb5892129e17d68da8b7e0e6`。固定Git fixtureの別実行では、作品を開き直す際のレビューを明示操作して再保存も成功。
- [x] Loader側のreceipt／4成果物保存契約をローカル実装。関連90件と、追加した開発置換拒否を含むauthoring 33件、build・型検査・scratch-vm型検査が成功。実compilerの4成果物もschema 2へ格納できた。旧readerは未知形式を拒否、通常schema 1は保持する。
- [x] 最新Editorへ候補tarballの完全版・SHA-512を固定。pin／責務境界11件とEditor型検査が成功。
- [ ] Loader公開→Editor CI・統合→Desktop固定更新後、新rendererの容量UIとschema 2保存・再読込を製品CIで確認する。
- [ ] Windows／Linux実hostの能力拒否CI。未確認architectureは対応済みにしない。
- [ ] 必要時ツール配信、取消・再試行・cache上限・削除、および他OSの実効的なcompile隔離。

このチェックリストは両Issue全体の完了を意味しない。Issueはopenを維持する。公開・CI・merge・Issue更新は、確定した公開案に対する承認後に行う。

## 実製品の証拠と限界

ローカルの実製品はPR #92のCI統合commit `ce661d2`のartifact（Editor `32f8953`、Loader 0.17.0）。既存artifactを再利用し、今回のmain／preload関連5ファイルをoverlayして実IPCの変更を確認した。最新mainは検証中にEditor `4845e4c`へ進んだため、旧製品の結果と最新版のCIを区別する。新しいUIは公開共有UIとのbrowser検証、新しい保存契約は候補Loaderとの結合で検証した。新renderer全体の受け入れへ読み替えない。

PR #92 artifact ZIP SHA-256は`cb29d021508c8d26f36feaa405bdbe551a7155f90ce715656c6302d77274ea0c`、DMGは`9d26d515418acf7a3526774c42447bca4b4f8b51d17df3e913261bae246a7f28`。製品renderer／GUI／VM revisionを照合し、専用一時profile、非表示offscreen BrowserWindow、show/focus抑止、native dialog拒否、sandbox・contextIsolation有効で実行した。画面表示・OS入力・利用者の作品変更は行っていない。

## 容量と方式

ツールは固定payloadをアプリへ同梱し、複数拡張で共有する現行方式。システムNodeやglobal packageを追加しない。必要時download方式を実装済みとは扱わない。

| macOS arm64での測定 | 初回 | 再build | 別拡張 |
|---|---:|---:|---:|
| 共有payload bytes | 22,386,873 | 同じ | 同じ |
| 専用runtimeの追加download bytes | 0 | 0 | 0 |
| 入力snapshot bytes | 71,940 | 71,940 | 71,895 |
| 4出力 bytes | 4,660 | 4,660 | 4,632 |
| ディスク上のsource/dependency/output cache bytes | 0 | 0 | 0 |
| compile用一時ファイル bytes | 0 | 0 | 0 |
| workerの観測RSS bytes | 82,771,968 | 84,164,608 | 83,099,648 |
| compile elapsed ms | 118 | 114 | 115 |

この3回の入力取得は公開固定commitのGit object fixtureで、HTTP downloadを測っていない。実GitHub取得は別の実製品検証で確認した。候補の取消／期限／画面遷移では保持jobを破棄し、結果の再取得を拒否する。ディスクcacheは存在せず、削除後も0。メモリの即時GCやRSS低下を保証する値ではない。

payloadをローカルtar.gzにした測定は9,026,706 bytes（約8.61MiB）。これは製品installerの増分ではない。実製品検証では100ms間隔77標本で、アプリと子processのRSS合計の最大859,996,160 bytesを観測した。共有ページを重複計上する可能性があり、物理RAMの厳密なpeakではない。compile用一時ファイルとChromium profileのcacheも区別する。

## 再現とCI

`scripts/verify-source-product.mjs`へ`TW_PLUS_SOURCE_PRODUCT_APP`と`TW_PLUS_SOURCE_PRODUCT_TEMPLATE`を指定すると、一時copyの実製品をheadlessで検証する。通常はcurrent Desktop／Editor revisionと製品moduleの一致を要求する。旧artifact検証だけは`TW_PLUS_SOURCE_PRODUCT_OVERLAY=1`と必要な`TW_PLUS_SOURCE_PRODUCT_ALLOW_OLD_EDITOR=<full SHA>`を明示し、差分・理由・revisionを証拠へ残す。`TW_PLUS_SOURCE_PRODUCT_LIVE_GITHUB=1`で実匿名取得、それ以外はCIの再現性のため固定commit fixtureを使う。

macOS afterPackは監視拒否の回帰を含む同梱runtime検査8件に加え、新しい製品検証を実行する。Loader 0.18.0入りの製品ではschema 2と全4成果物を要求し、保存後の再読込でも保持を確認する。Windows／Linuxの能力拒否は各実hostでNode 26を使用する。CI未実行の結果をローカル成功から推定しない。

ローカル証拠は[受け入れJSON](evidence/source-build-default-on.json)に記録する。
