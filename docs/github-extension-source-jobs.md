# GitHub ソース取得と隔離ビルドの限定 job API

対象は [Desktop #67](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/67) と [Toolchain #103](https://github.com/kubohiroya/sb3-toolchain/issues/103)。ブランチは `feat/extensions/github-source-jobs`。PR #79／#82／#81／#89を取り込んだmain `00e7bbedb8dbad59a28eca8bfd4aec51ee24bc06`へ載せ替え、限定job API → 入力・導入確認UI／Loader接続の順で進める。

## 今回の範囲と起動時フラグ

mainが固定するToolchain公開版0.31.3のGitHub brokerを、検証済みcompiler payloadから利用する。Manifest 0.9.1／Rolldown 1.3.4、package lockとEditor固定754590fを保持し、依存graphは変更しない。compileは従来のmacOS隔離workerで行い、main内で外部ソースや設定を実行しない。PR #89の初回追加・再開診断も保持する。

機能フラグは `config/feature-flags.js` で起動時に読む `TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD`。**既定 ON**、`0` を明示した場合だけ停止する。既存のソースビルドも有効で、検証済み macOS payload が利用できることを前提とする。Windows／Linux／MAS は capability を返さない。

この差分には GitHub 入力 UI、導入確認 UI、Loader への作品反映、実行承認は含めない。capability を確認した固定 Editor のトップフレームだけが利用できる準備 API。source build の成功は拡張の実行承認にならない。両 Issue は未完了のまま保持する。

PR #90で上記の限定APIを統合した後の継続は、[GitHub入力・導入確認UIとLoader接続](github-extension-source-install.md)を参照。UI用に所有IDを即時返却する `begin` を追加し、従来の `prepare` は保持する。

## IPC 契約

preload は `EditorPreload.githubExtensionSource` を、利用可能な場合にだけ公開する。main は呼出元 webContents、mainFrame のオブジェクト同一性、`tw-editor://./plus-gui/gui.html` の完全な origin/path を照合する。

| 操作 | 入力 | 結果 |
| --- | --- | --- |
| `environment` | なし | 検証済み同梱ツール量、追加runtime取得・ディスクcache・compile temp量。取得・compileを開始せず、pathを返さない |
| `begin` | `prepare` と同じ | 取得開始時の `job` と状態を即時返す。入力UIは取得中も自身のIDで取消する |
| `prepare` | `{repository, ref?, expectedCommit?}` | 公開 GitHub ref を commit に固定して入力を取得。`job`、`prepared`、拡張 ID、出所と取得量。compile はしない |
| `build` | 不透明な `job` | 同じ snapshot を隔離コンパイルし、出力 hash と receipt を照合。`ready` または安全な失敗状態 |
| `status` | 同じ窓の `job` | 状態、出所、計測値、既知の失敗コード・相対診断。入力本文は返さない |
| `result` | `ready` の `job` | 検証済み4成果物、receipt、bundle/API/source map hash と計測値 |
| `cancel` | `job?` | 同じ窓の job を取り消し、処理の終了を待つ。旧 `prepare` 向けの引数なし契約を維持。新UIは `begin` の所有IDを必ず渡す |

repository は `owner/name` だけ。ref は最大128文字で制御文字・空白を拒否する。URL、任意パス、shell、コマンド、引数、headers、token、fetch 実装は renderer から受け取らない。broker は `https://api.github.com/repos/<owner/name>/...` のみを利用し、資格情報を付けず redirect を拒否する。取得の本体・blob integrity は Toolchain が所有する。

prepare 後は返した commit と入力バイト列を保持する。ref を build 時に再解決しない。`expectedCommit` が異なれば失敗する。snapshot は許可した名前、最大128ファイル・単体1 MiB・合計4 MiBを再確認してコピーする。未信頼 scripts/config を実行せず、ソースは renderer に返さない。

## 状態・上限・片付け

状態は `fetching → prepared → building → ready`。失敗は `failed` とし、未完成の result を返さない。失敗後は新しい prepare で再試行できる。

- 1窓1 job、main 全体で入力／成果物を保持する job は最大2件。既存の compiler の同時実行上限も最大2件。
- job は取得開始から120秒で失効。取得自体は Toolchain の45秒、compile は既存の15秒上限を持つ。
- 入力を immutable copy として保持し、build 成功・失敗で解放する。完成候補も取消・失効・トップフレームの画面遷移・renderer 終了で破棄する。
- cancel は AbortSignal を伝え、既存 worker の close を待つ build promise の終了まで待つ。古い非同期処理が新 job の状態や timer を変更しない。
- ファイルに取得 cache／出力 cache／temp を作らず、作品・開発フォルダ・Desktop profile を変更しない。計測値は既知の非負整数だけを公開する。
- diagnostics は最大16件のcodeと `src/` 内の相対ファイル・行・列に限定する。fileは最大512文字、行・列は1〜9,999,999。raw Error、source snippet、絶対パス、実行環境の詳細は返さない。

result は実行承認・local session の権限を含まない。後続の UI／Loader 接続では API manifest と成果物 lock を検証し、導入確認・実行承認を別途行う。

## 受け入れ基準と証拠

- [x] PR #90時点の既定OFFと、固定 Editor トップフレーム以外からのIPC拒否。現行の既定ON検査は継続記録を参照。
- [x] 任意パス・token・command、commit 差替え、巨大入力、不正な成果物、raw 診断を拒否。
- [x] prepare では compile せず、同じ固定 snapshot だけを build。result 取得だけでは実行信頼を与えない。
- [x] 取得中・ビルド中の取消、古い job の結果破棄、全体2件上限、画面遷移・renderer 終了・期限切れの解放。
- [x] Node 26の関連22 testsがskipなしで成功。不正な出所・診断上限、PR #89の初回追加・再開、既存の表示を確認。
- [x] 公開Template 0.13.2の固定commit `13ff059a303963e583ca1d7a7f06ca158d05ae71` を実取得し、job API → 実隔離build → 共有artifact lock → 取消後の結果拒否が成功。Node 26に加え、実Electron 43.8.4のNodeモード（内蔵Node 24.22.1）でも新しいbroker経路を確認した。通常のNode 24 matrixではない。
- [x] 全4成果物のhashがPR #82のToolchain 0.31.3基準値と一致。これはこのfixture・macOS arm64での測定で、任意ソース・全OSの再現性の保証ではない。
- [x] native worker／payload／隔離policy／既存build関数とnative testはmainから不変。追加resolverとURL importを除いたmoduleのAST同一性を確認し、[PR #89の配布物CI](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46193767358)のmacOS afterPack 7件成功・skip 0を既存境界の範囲で再利用した。新規brokerとbuildの結合は上記の実取得で確認する。
- [ ] Electron の実 IPC transport、固定製品 renderer、GitHub 入力・導入確認 UI と Loader の統合。
- [ ] 新しい配布物での CI／afterPack、他環境の受け入れ、必要時取得と cache 管理。

[実取得・隔離ビルドの証拠](evidence/github-extension-source-jobs-macos-arm64.json)。既存の検証済みElectron 43.8.4とmainと同じToolchain 0.31.3 payloadを使用し、job transportはin-process fixture。GUI・新しいDMGは起動していない。payloadは22,386,873 bytes、取得143,316 bytes、入力71,940 bytes、出力4,660 bytes、追加runtime取得は0。RSSはサンプリングによる観測値。

再現手順:

```sh
node --test test/github-extension-source-jobs.test.js test/local-extension-development.test.js test/local-extension-feedback.test.js
TW_PLUS_SOURCE_BUILD_ELECTRON=/absolute/path/to/trusted/Node-mode-Electron \
TW_PLUS_SOURCE_BUILD_RESOURCES=/absolute/path/to/prepared/Resources \
node scripts/verify-github-extension-source-jobs.mjs
```

証拠の保存先は `TW_PLUS_SOURCE_JOBS_EVIDENCE` で指定できる。既定では事前に `dist` を作り、`dist/github-source-jobs-evidence.json` へ保存する。実取得を繰り返すときは固定commit・payloadと検証対象source hashを照合する。

## 切り戻し

`TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0` を明示して再起動し、新しいcapabilityの公開を停止する。画面を閉じれば保持jobも取消される。必要なら本差分をrevertし、mainの検証済みcompiler payloadを保持する。元作品・正常成果物・ユーザーのソースを削除しない。既存ローカルソースビルド全体を止める場合は `TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD=0`。

既定ONへの変更と容量の事前表示は[継続記録](source-build-default-on.md)を参照。
