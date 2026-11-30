# Windowsの能力0 LPACで使うoffline runtimeと製品接続

対象は [Desktop #67](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/67) と [Toolchain #103](https://github.com/kubohiroya/sb3-toolchain/issues/103)。ブランチ `feat/extensions/windows-source-sandbox`、[PR #99](https://github.com/kubohiroya/turbowarp-plus-desktop/pull/99)、base `feat/extensions/linux-source-sandbox`。依存順は #97 → #98 → #99。

[製品CI 46376185646](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46376185646)はcode head `4346f846f4ec0069c5fb6fa05a83ba40b166907c` で成功。**runtime61,900,800 bytes（59.03 MiB）、製品native7件・実ASAR7件・unit/UI37件がすべて失敗/skip0**。能力0 LPACで必要時取得、共有cache/改変拒否/削除後再取得、実Node照合、全否定テスト、4成果物hash一致を確認した。Windows専用flagは既定OFFで、最終NSISは未開始。rendererはbuild-info fixture、取得は固定archive broker fixtureであり、可視製品UIや公開CDNの受け入れとは区別する。詳細は[製品証拠](evidence/windows-product-source.json)。

## 方式と境界

registryReadは不採用を維持する。stock Electron 43.8.4は能力0でWinsock初期化に失敗するため、compiler worker専用の固定Node 24.22.1をソースからビルドする。現在のElectron内蔵Nodeと同じ版で、24/26の汎用test matrixを追加する目的ではない。

署名確認済みNode tag v24.22.1のcommit `ce7aaf1cee78b8cf0ce17364260535c418d3ed26` を固定し、以下の3ソースだけを変更する。

1. libuv `win/winsock.c`: IPアドレス定数を残し、WSAStartup/provider検出を呼ばない。
2. `src/node.cc`: standalone初期化に既存の `kNoStdioInitialization` を指定し、継承済み標準handleを使う。
3. OpenSSL `rand_win.c`: header読込み前にNodeと同じWindows 10の最低条件を明示し、既存のBCryptGenRandom経路を選ぶ。OpenSSL DRBG、RAND status、Nodeのseed/CSPRNG fatal checkは保持する。

`small-icu` でUnicode正規表現を維持する（[Node公式対応表](https://nodejs.org/download/release/v24.22.1/docs/api/intl.html#options-for-building-nodejs)）。固定build引数は `build/windows-offline-runtime.json` から照合し、source/patch/build条件を証拠に含める。異なるソースと二重patchは書換え前に拒否。CLIはclean/HEADも確認する。npm/corepack/inspector/Node optionsを同梱・有効化しない構成で、LICENSEをartifactに含める。

署名のない試作exeのPE subsystemだけをCONSOLE(3)からWINDOWS(2)へ変え、OSのconsole初期化を避ける。entry pointと全code/dataは維持する。変更はoffset 212の1byteのみ。未知の形式・署名済みexe・単独の二重変換を拒否する。固定Node workerだけを実行し、rendererや可視windowは作らない。

Windows compiler内にはapp所有のpackage.jsonを固定してlock/descriptorへ含め、package scope探索を閉じる。projectのmetadataを採用したり、host祖先directoryへread ACLを付けたりしない。

この変更自体をセキュリティ境界にしない。開始時から能力0のLPAC、network/COM能力なし、compiler/runtimeのread/execute ACL、継承handle3個、子process禁止、1 processのJob、wall/CPU/commit memory制限、親死亡停止を維持する。通常token、起動後の降格、host registry ACL変更、API hook、registry仮想化へのfallbackはない。renderer/IPCへ実行pathや引数の指定を追加しない。

## 従来試作の検証と固定artifact

手動scope `verification=windows-runtime` は試作、`verification=windows-product` は試作に加えて製品のcache/builder/ASAR経路を検証し、いずれもpackage jobを明示的に除外する。NSIS生成/実行、Release/npm公開のstepはない。テスト制御はRunAsNode fuse確認済みElectron、隔離workerは固定Nodeを使う。

| 検査 | 成功結果 |
| --- | --- |
| 起動 | 同じ能力0 LPACでREADY LF |
| kernel lock | 競合拒否、親死亡後に同じlockを再取得 |
| 親死亡/予算 | worker停止、取消/timeout/出力/memory制限 |
| OS境界 | 外部read/write/chmod/signalをEPERM、子process/通信を拒否。正の通信対照成功後のisolated接続0、環境は固定4項目のみ |
| 暗号乱数 | 隔離内外のBCryptGenRandom/ProcessPrngがstatus0。実crypto.randomBytesも成功。生成値は返さない |
| registry/token | LPAC=1、capabilityCount=0、registryReadなし。private read/writeとpersistent Environment readはすべて拒否5。正の対照を要求し、実資格情報の値は読まない |
| compiler | 固定Template `13ff059a303963e583ca1d7a7f06ca158d05ae71` の4成果物/全hashがLinux/Macと一致。Node 24.22.1かつElectron欄なしを実情報で照合 |

詳細は [成功証拠](evidence/windows-offline-runtime.json)。artifactは [15350337097](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46361424229/artifacts/15350337097)。9件の証拠JSONをHTTP Rangeで取得（5,887 bytes）し、ZIP entry CRCと内容の相互整合を確認した。全ZIP digestやexe全体の独立ダウンロード検証とは区別する。

Node buildはrun `46358112732`/head `fa27f421c9d923192f801d7ed558cb09af5ecd96` を再利用し、source/patch/build条件と実byte列を照合した。runtime SHA-256は `a79a933bc35a911f9a36448f1bb0f540376d1a6226bfd0f308b5c2a0e30d8bd8`、元console imageは `dcaf9c8adb3cb1dc0bf1f45b275e42a13c1a34909a3933869b505eddc3026846`。既に変換した固定imageも元hashから同じbyte列が再現されることを要求する。source/build条件が変われば旧artifactを拒否し、artifact取得のCI権限はreadだけとする。

## 容量と製品接続のDoD

従来の試作runtime73,725,440 bytes（約70.31 MiB）から61,900,800 bytes（59.03 MiB）へ削減し、単体64 MiBより5,208,064 bytes小さくした。成功CIの圧縮量は31,997,725 bytes（runtime21,751,560 + compiler10,246,165）、payload89,543,983 bytes。単体64 MiB・圧縮64 MiB・展開128 MiBの上限は変更しない。CI ZIP容量を製品の取得量として表示せず、descriptorの実圧縮量を使う。

試作成功だけではNSISへ進まない。

- [x] Windows x64試作7件成功、失敗/skip0、4成果物hash一致。
- [x] 固定source/patch/build条件、実PE/SHA-256/容量を記録。
- [x] 単体64 MiB上限への対応を決め、圧縮64 MiB/展開128 MiBを含め実測で確認。
- [x] app所有descriptorへruntimeの版/hash/容量/license/recipeを接続し、通常拡張は取得0、source build確認後だけ必要時取得。
- [x] 共有cache、取消/破損/失敗時の作品/正常成果物保持、削除後の再取得、runtime取得量の正しい容量表示。
- [x] 未署名候補の実runtime照合/receiptの製品接続。Electron版を偽装せず、runtime/worker/descriptorの改変を拒否。
- [x] 製品経路で取得、local/GitHub compile、共有、削除後再build、全否定テストが失敗/skip0。
- [ ] 上記成功後だけ同じcode headの最終NSISを生成し、抽出したexe/ASAR/helper/descriptorで再検証。

署名する場合は署名後のbyte列で固定hashを作り、別途検証する。runtimeは必要時取得とし、installerへ同梱する予定はない。未知のNode版へ自動追随せず、更新時にも同じ検証を要求する。

## 容量削減・製品接続（2026-11-30 JST）

検証済みの構成は `small-icu` とN-API・暗号処理を残し、Inspectorに加えてAmaro、SQLite、Node startup snapshot/code cacheを除く。固定Nodeのconfigure.pyが持つ `--without-amaro --without-sqlite --without-node-snapshot` を指定する。単体64 MiB・圧縮64 MiB・展開128 MiBの上限は変更しない。旧70.31 MiB artifactはbuild条件が異なるため再利用を拒否し、新buildで59.03 MiBを実測した。再検証ではこの新runtimeだけをsource/patch/build/容量/元image・変換後imageのhash照合で再利用する。snapshotを除く影響も従来の起動1500 ms・compile/資源予算のまま実OSで成功した。

Windows専用flag `TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD=1` は起動時固定・既定OFF（`config/feature-flags.js`）。既存のlocal/GitHub source build flagも引き続き必要。通常拡張の利用では取得しない。Windowsの選択前にはcompilerを取得せず、同梱したCRT/console不要のnative policy probeを同じLPAC/Jobで起動し、能力0・LPAC・system RNGを確認する。runtime取得後は実Nodeを隔離内で起動し、worker結果の実Node版/OS/archとElectron欄が存在しないことを照合する。probeもapp所有hashで固定し、どちらかが不成立なら機能を返さない/ビルドを失敗させる。

runtimeはcompilerと同じ固定archive・kernel lock・atomic cache generationへ接続する。descriptorに固定Node版、source commit、exe/build証拠のhash、LICENSE、全ファイルのsize/hashを含める。compiler/runtimeを独立したgzip memberへ分け、従来のTWCP1展開形式を保ちながら、実圧縮byte数をruntime分とcompiler分に分配する。UIは両者の合計を取得量として表示し、再利用では両方0にする。既存のreceipt検証を継続し、保存形式やElectron版を偽装しない。helperの能力・ACL・継承handle・Job条件は変更しない。

| 検証段階 | DoD・現在の状態 |
| --- | --- |
| ローカル単体/UI | 対象37件成功、失敗/skip0。固定runtime契約、cache改変/偽lock、取消/不正archive、取得量合計、IPC/Loader、既定OFF、NSIS gateを検査 |
| 共通macOS回帰 | native5件成功、失敗/skip0。実ASAR内mainコードでもnative5件と全4成果物hash、削除後再取得、helper改変拒否が成功。rendererはbuild-info fixture、取得は固定archiveを返すbroker fixture。可視UI/公開CDN/Windows/最終配布物の受け入れとは区別 |
| Windows新build | exe61,900,800 bytes、圧縮31,997,725 bytes、payload89,543,983 bytes。固定source/patch/build/PE/実体hashを照合し、全上限以内 |
| Windows製品native | 7成功・失敗0・skip0。private registry read/write・永続Environment readの拒否、file/process/network/env拒否、正の通信対照とisolated接続0、crypto、lock/親死亡、取消/出力/timeout/memory、local/GitHub snapshot compile、共有/削除後再取得、cached runtime改変後の検証済み再取得が成功 |
| Windows実ASAR | 同じ製品mainコード・実Electron制御・固定Nodeで上記7件成功、失敗/skip0、全4成果物hash一致。helperとpolicy probeの改変拒否も成功 |
| 最終NSIS | 未開始。上記全成功の証拠とcode identity、runtime hash、descriptor/helper/probeの実体hashが一致するまでpackage scriptが生成前に拒否。今回のwindows-product scopeにはNSIS生成stepがない |

`windows-product-acceptance.json` は全成功後だけ出力する。partial/skip/失敗/容量超過/異なるcodeやruntime/異なるtoolsではNSIS gateを満たさない。コードの同一性は実装・設定・workflow・test・依存のGit blobで照合し、docsだけの更新は再実行理由にしない。署名後hash、安定版全検証、profile実容量、公開CDN live配信は後続の受け入れとして残す。

今回の親死亡canaryでは、監視準備前に応答する旧fixtureでmacOS初回1件の失敗を再現した。製品workerと同じ入力待ち後にPIDを返す順序へ修正し、停止のassertや4秒の確認期間は維持してnative5件とASAR5件が成功した。失敗ログを保持し、過去の未確定な全失敗原因を解明したとは断定しない。

- Doing: 検証済み製品経路の記録と後続の受け入れ整理。branch `feat/extensions/windows-source-sandbox`、依存 #97 → #98 → #99。
- ToDo: 別段階の最終NSIS抽出検証。署名後hash・安定版全検証・profile容量・公開CDN live配信と実renderer/Loader UIはさらに後続。
- Done: 容量削減、製品native7件・実ASAR7件・unit/UI37件、共通macOS native/ASAR、全4成果物hash、改変拒否/再取得、workflowのbuild条件一致/package除外。

## 新runtimeの実測とASAR修正

[最初の製品CI 46370054889](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46370054889)はhead `3d17b9f666b3c6bc887f206a2780315428cec292` で新buildに成功した。runtimeは61,900,800 bytes（59.03 MiB）、単体64 MiBの上限まで5,208,064 bytesの余裕。SHA-256は `9dde6bd8b7c88f6d90f9646d30ad52ffaa1a9722375ad5196937d1b51a257f6b`。圧縮31,997,628 bytes（runtime21,751,463 + compiler10,246,165）、payload89,543,593 bytesで、各上限以内。試作7件・unit/UI37件・製品native7件はすべてfail/skip0。製品nativeは実Node照合、private/永続Environment拒否5、全4成果物hash、runtime改変後の検証済み再取得とcache削除後再buildを確認した。

ただし実ASAR検証はnested entryのbuild-info.json読出しで停止した。ASAR APIへ渡すentryをWindowsのnative separatorへ正規化しておらず、fixtureの1階層のmain/configは照合できたがrenderer metadataには到達できなかった。検査を省略せず、`path.join` でnative pathを渡す修正を行う。macOSの同じASAR内native5件・helper改変拒否の回帰は成功。この時点ではWindowsのASAR7件が未完了で、NSIS gateは未成立だった。後続CIで次のheadless設定も修正して7件成功。最終NSISは未開始のまま。

再検証は上記runのartifact15355902463を固定し、同じsource/patch/build条件、実容量、元imageと変換後imageのhashを要求して再利用する。70.31 MiBの旧artifactや異なるruntimeは引き続き拒否する。能力/ACL/予算/容量上限/否定条件は変更しない。

成功した製品CIでは、headless制御プロセスへ既存の `TW_PLUS_DESKTOP_RENDERER=0` を明示した。ElectronのUI APIを要求せず、実ASAR内の製品backendを検証する。workerの固定環境、製品flag既定値、LPAC/Job/ACL/全否定条件は変更していない。code identityは `85ad035e5811112c48fa3d71db1be0f767d39ac750cb36f99cc11b6e0e8d6265`。成功artifact15356557577からJSON22件とhelper/probe3本をRange取得（275,364 bytes）し、ZIP entry CRC、descriptor/build証拠、runtime情報、tools hash、全4成果物、受け入れ述語を独立に照合した。全ZIP digestやNode exe全体の独立取得とは区別する。docsだけの後続更新はこの実装と検証の同一性を保つ。

## 運用ログ（2026-11-30 JST）

- start: registryReadなしの固定Node方式を試作。
- blocked: [46321577423](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46321577423)はNode build成功、console初期化で0xC0000142。
- blocked: [46324831151](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46324831151)はconsole-freeでNodeへ進むがCSPRNG seed assert。チェックは維持。
- done: [46354314991](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46354314991)で能力0のsystem RNG成功を確認。旧Nodeのassertは引き続き失敗。
- blocked: [46354730876](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46354730876)はBCrypt修正で6成功/1失敗。without-intlのUnicode機能不足を確認。
- blocked: [46358112732](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46358112732)はsmall-icuで6成功/1失敗。親package.json探索拒否と単体容量超過を確認。
- done: [46361424229](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46361424229)は固定compiler内で探索を閉じ、7成功/失敗0/skip0。製品経路/容量/最終NSISはpending。
- note: 初回の共有macOS nativeでは親死亡1件が不成立。診断付き単独5回と最終native5件は成功したが初回原因は未確定。失敗証跡を保持し、Windows結果と区別する。

- start: 容量削減と製品接続候補をローカル実装。対象37件・macOS native5件・ASAR内native5件が成功。Windowsの新build/製品検証は公開承認後のCI対象で、NSISは未開始。

- blocked: 新runtimeは容量・native7件成功。最初の製品CIはASARのnested path読出しで停止したためnative separatorを修正し、固定runtimeで再検証する。NSIS gateは未成立。

- blocked: [再検証CI 46375677836](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46375677836)は同一runtime再利用・単体/UI37件・製品native7件成功。ASAR metadata照合も通過したが、headlessホストでrendererの自動判定がelectron APIを要求して停止。headless制御プロセスへ既存のTW_PLUS_DESKTOP_RENDERER=0を明示し、renderer APIを使わず同じbackendを再検証する。隔離workerの固定envや製品flagの既定値は変更しない。

- done: [製品CI 46376185646](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46376185646)が成功。固定runtime59.03 MiB、製品native7件・実ASAR7件・unit/UI37件が失敗/skip0。先の2件のASAR検証ホスト不備は解消。NSIS開始条件の受け入れ証拠を出力したが、NSIS生成/実行は行っていない。

## rollback

候補に問題があれば `TW_PLUS_DESKTOP_WINDOWS_OFFLINE_SOURCE_BUILD` を未指定または0にして再起動し、能力0/Windows未対応/取得0へ戻す。新archiveを取得・実行せず、能力付与で回避しない。実験scopeを選ばず、必要なら試作差分をrevertする。製品source buildは `TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD=0`、GitHubのみは `TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0` を明示して再起動すれば停止でき、保存済みschema2作品/source/正常成果物を保持する。最終配布物など残るDoDのためPR/IssueはDraft/openを維持する。
