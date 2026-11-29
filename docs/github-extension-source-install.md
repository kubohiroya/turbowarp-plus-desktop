# GitHub入力・導入確認UIとLoader接続

[Desktop #67](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/67) の継続。
現行の既定値・保存契約・実製品検証は[継続記録](source-build-default-on.md)を参照。以下の依存と初版の受け入れ結果はPR #92時点の記録を含む。
依存は [PR #90](https://github.com/kubohiroya/turbowarp-plus-desktop/pull/90) の限定job APIで、main `1661b6204adfe39ca873829c038d82772e3282d1` から `feat/extensions/github-source-install-ui` で直列に実装する。
共通UIは固定Editorのsecurity-dialog 0.15.1の `ExtensionRow` を使い、実行許可と作品変更は同じEditorのLoader 0.17.0の通常 `add` 経路へ委ねる。
package lock、Editor固定 `754590f97b7408dc4008428835be7cc1535441c8`、Toolchain 0.31.3、Manifest 0.9.1、Rolldown 1.3.4を維持する。

## 利用手順と既定ON

起動時固定の `config/feature-flags.js` にある `TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD` は**既定ON**。明示的な `0` だけが停止指定になる。
既存ソースビルドも有効で、検証済みmacOS compiler payloadを利用できる場合に限り、環境変数を指定せずに設定メニューに「GitHubのソースから拡張を追加…」を表示する。Windows／Linux／MASにはcapabilityを公開しない。

1. `owner/repo` または `https://github.com/owner/repo` とrefを入力する。ref省略時はHEAD。資格情報、query、fragment、`tree/...` を含むURLは受け付けない。
2. 「ソースを取得してビルド」で限定brokerを呼び、取得したcommitへ固定して隔離compileする。この操作は実行許可や作品変更を行わない。
3. 共有行で拡張名・ID、repository、完全なcommit、sandbox内実行・作品への同梱を確認する。詳細にはJSのSHA-256と利用可能な容量・時間の実測値を表示する。作者のbannerはこの候補表示から取得しない。
4. 「作品への追加・実行許可を確認…」で生存中jobの成果物を再検証し、既存Loaderへ渡す。新しい信頼が必要ならEditorの既存確認画面で決定する。既存の信頼を再利用する判断もLoaderが所有する。
5. 許可後の追加が成功したらSB3を保存する。JS本体、digest、固定commitを示すGitHub URLが作品に保存される。候補を取得しただけでは保存されない。

取得前に同梱ツール・追加download・保存source cache量を表示する。`supportsSourceBuildRecords`がtrueのLoaderにはreceiptと4成果物も渡し、確認済み記録が追加直前に変われば停止する。通常の旧Loader経路も維持する。

標準profileはsandboxedのみ。独自のpermission付与、unsandboxedへの変更、development buildの適用APIは使わない。resource宣言は推測で補わず、共有UIの表示規則に従う。

## IPCと候補の寿命

- `begin(request)` を追加し、取得完了を待たず所有job IDを返す。入力・呼出元検証と上限は既存 `prepare` と同じ。`prepare` の完了待ち契約も維持する。
- UIは必ず自身が受け取ったIDで取消する。取得中に閉じた場合も遅れて返ったIDだけを取り消す。busyの場合に他のjobを引数なしで取り消さない。
- 候補はJSを非公開のコピーとして保持する。mainの4成果物・receipt検証に加え、rendererで出所・ID・marker・JS hashを照合し、追加直前にも再照合する。Loaderの `onPrepared` でもID・digest・sandboxed・出所を確認する。
- 取得／build／候補表示中の取消、画面の終了、作品置換、Loader破棄、job失効で候補を破棄する。build取消は終了待ちより先にbackendへ通知する。
- ready中はjobの120秒期限を監視する。追加操作では再検証後にjobを解放し、以降の取消と許可・作品反映はLoaderのAbortSignalとtransactionに従う。
- 拒否・読み込み失敗はLoaderが元作品を維持・復元する。復元自体に失敗した `PROJECT_RECOVERY_REQUIRED` は元作品データを含む例外を既存エラー画面へ渡し、再読み込みまで追加を止める。
- raw compiler Error、絶対パス、source本文を表示しない。既知の失敗codeと既存の上限付き相対診断だけを表示する。

PR #92のLoader 0.17.0はbuild receipt／4成果物lock全体の保存契約を持たない。継続実装では0.18.0候補と結合しているが、公開・Editor固定更新・新製品CIまで完了したとは扱わない。[Toolchain #103](https://github.com/kubohiroya/sb3-toolchain/issues/103)の保存要件と[継続記録](source-build-default-on.md)を参照。

## PR #92の受け入れと継続

- [x] capabilityがある場合だけ日英入力UIを表示し、既定ON・明示的な0での停止を確認する。
- [x] 取得・compileと追加／実行許可を分離する。候補だけではVMを変更しない。
- [x] bytes・commit・receiptの変更、Loader hostの置換、期限切れを拒否する。
- [x] 取得応答前・build中・許可待ちの取消、作品置換、拒否、Loader rollbackを確認する。
- [x] 復元不能時の元作品データとエラー画面への引き渡し、追加停止を確認する。
- [x] 公開Loaderの通常追加でSB3内のJS・digest・固定commit URLが一致する。
- [x] Node 26の当初32件、公開Loader結合5ケース、保護有効のheadless Chromiumの日英18ケースが成功。下記のCI修正後は変更test fileの10件、公開Loader4ケース、browser18ケースを再確認し、変更しない他23件とnative結合は既存成功を再利用する。詳細は[証拠](evidence/github-extension-source-install.json)を参照。
- [ ] 更新headの配布物CI、実Electron IPC transportと固定製品rendererでの受け入れ。
- [ ] 他OS／architectureの実効境界、必要時取得、容量表・cache管理、receipt全体保存の共通契約。両Issueはopenを維持する。

ブラウザ検証は実React 16.14.0、公開security-dialog 0.15.1／Loader 0.17.0を使い、1280×900／640×480、日英の許可・拒否・rollbackと狭い画面の取得取消・期限切れ・復元不能を確認した。VM／IPC／Modal／CSS Modulesはfixture。横幅の超過なし、狭い画面でスクロールした追加ボタンへの到達、ブラウザ例外なしを確認した。
ネイティブ結合の1ケースは公開Template 0.13.2の実取得→限定begin API→既存macOS隔離compiler→公開Loader→SB3を通し、PR #82と同じJS hashを確認した。ElectronはNodeモードのみで、製品GUI・OS入力は操作していない。

再現する対象テスト:

```sh
node --test test/github-extension-source-jobs.test.js test/github-extension-source-install.test.js test/local-extension-development.test.js test/local-extension-feedback.test.js

# 固定Editorの依存をnpm ciした後。通常は4ケース、実compiler指定時は5ケース。
TW_PLUS_EDITOR_SOURCE=/absolute/path/to/pinned-editor \
node scripts/verify-github-source-install.mjs
```

実取得を含める場合は `TW_PLUS_SOURCE_BUILD_ELECTRON` と `TW_PLUS_SOURCE_BUILD_RESOURCES` に既存検証済みruntime／payloadを指定する。証拠出力先は `TW_PLUS_SOURCE_INSTALL_EVIDENCE`。通常のNode 24 matrixは追加しない。
PR #92のLinux配布物CIは対象33件と公開Loader4ケースが成功した。現行CIも上記4 test fileと固定EditorのLoader結合を実行する。worker／payload／隔離policyを保持し、過去の成功を新しい配布物CIの成功と読み替えない。

### PR #92の標準renderer依存解決の修正

初回公開head `48ec1e5` のD3とLinuxの32件・Loader4ケースは成功したが、配布物CIのLinux／Windowsは `webpack:prod` で失敗した。標準rendererでも到達するcontrollerが、Plus renderer専用のsecurity-dialogを直接importしていたことが原因。Editor固定の変更はこの標準buildの失敗原因ではない。
`extension-source-metadata.js` を標準側の利用不可adapterとし、Plus webpackだけが固定Editorの共有parserへaliasする。既存のLoader adapterと同じ境界で、通常rendererへ新しい依存を追加しない。metadata parserとLoaderの実装・信頼判断は変更しない。
実Webpack 4.47.0でcontrollerのimport graphをビルドする回帰テストを追加し、修正前の同じ解決エラーと修正後の成功を確認した。これは対象module graphの検査であり、製品renderer全体のbuild成功とは区別する。再公開後の配布物CIで全体を確認する。

## 切り戻し

`TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0` を明示して再起動し、メニューとcapabilityを停止する。保持jobは取消／期限／画面遷移で破棄する。必要なら今回のUI・接続・begin追加をrevertし、PR #90の準備APIと既存compilerを保持する。保存済みSB3、正常成果物、ユーザーのsourceを削除しない。

既定ONへの変更と残課題の受け入れは[継続記録](source-build-default-on.md)を参照。過去のPR #92証拠JSONにある既定OFFは当時の測定条件で、現行の起動条件は上記とする。
