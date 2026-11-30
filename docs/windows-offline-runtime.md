# Windowsの能力0 LPACで使うoffline runtime試作

対象は [Desktop #67](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/67) と [Toolchain #103](https://github.com/kubohiroya/sb3-toolchain/issues/103)。ブランチは `feat/extensions/windows-source-sandbox`、[PR #99](https://github.com/kubohiroya/turbowarp-plus-desktop/pull/99)、baseは `feat/extensions/linux-source-sandbox`。#98に依存し、試作・Windows native・製品cache接続・製品native・最終NSISの順に直列で進める。

## 方式と境界

`registryRead` は不採用を維持する。固定Electronは[libuvのWinsock初期化](https://github.com/nodejs/node/blob/ce7aaf1cee78b8cf0ce17364260535c418d3ed26/deps/uv/src/win/winsock.c)のWSAStartupで10107となり、compilerのimport前に終了する。JSのbootstrapではこの呼出しを避けられない。

候補はWindowsのcompiler worker専用Node 24.22.1を固定ソースからビルドする方式。現在のElectron内蔵Nodeと同じ版で、24/26の汎用テストmatrixを追加する目的ではない。通常のDesktop/rendererは変更しない。

GitHub上で署名確認済みのtag v24.22.1が指すcommit `ce7aaf1cee78b8cf0ce17364260535c418d3ed26` を固定し、次の3ファイルだけ変更する。

1. `deps/uv/src/win/winsock.c`: IPアドレス定数の初期化を残し、WSAStartupとnetwork provider検出を呼ばない。
2. `src/node.cc`: standalone Nodeの初期化に既存の `kNoStdioInitialization` を指定し、brokerから継承した標準handleを使う。
3. OpenSSLの `rand_win.c`: Node 24と同じWindows 10の最低条件をheader読込み前に明示し、既存のBCryptGenRandom entropy経路を選ぶ。OpenSSL DRBGとNodeのCSPRNG/seedのfatal checkは保持する。

small ICUでUnicode正規表現を維持し、Nodeの既存Unicode入力契約を変えない。build引数とconfigure flagsも固定証拠へ含める。全変更対象のSHA-256を先に照合し、異なるソースと二重patchは書換え前に拒否する。CLIはcheckout全体のcleanとHEADも確認する。標準buildに `nonpm nocorepack small-icu no-cctest no-NODE-OPTIONS openssl-no-asm` と `--without-inspector` を指定し、LICENSEをartifactに含める。

初回実OSではNode buildに成功したが、console imageの起動が `0xC0000142` で終了した。CRTなしprobeと同じくOSのconsole初期化を避けるため、署名されていない試作exeの[PE Subsystem](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format)だけをCONSOLE(3)からWINDOWS(2)にする。entry pointと全code/dataを維持し、実Nodeでは変更offsetが212の1byteだけであることも照合した。Nodeがwindow UIを作る方式ではない。未知の形式・署名済みexe・二重変換を拒否する。

同じNodeのソース/patch/build条件に対するharness再検証は、small-icu buildのrun `46358112732`（head `fa27f421c9d923192f801d7ed558cb09af5ecd96`）だけを再利用する。固定artifactの73,725,440 bytes・SHA-256 `a79a933bc35a911f9a36448f1bb0f540376d1a6226bfd0f308b5c2a0e30d8bd8` と全source/patch/build条件を照合する。既にconsole-freeのimageは元のconsole hash `dcaf9c8adb3cb1dc0bf1f45b275e42a13c1a34909a3933869b505eddc3026846` も検証し、同一byte列が再現される場合だけ採用する。単独の二重変換は引き続き拒否する。CIのartifact取得はread権限だけで、workerの能力は0のまま。source/patch/build条件が変われば旧buildを拒否する。

この変更自体をセキュリティ境界にはしない。開始時から能力0のLPAC、network/COM能力なし、compiler/runtimeのread/execute ACL、標準handle3個のみ、子process禁止、1 processのJob、wall/CPU/commit memory制限、親死亡時停止を維持する。通常token、起動後のtoken降格、host registry ACLの変更、API hook、registry仮想化へ切り替えない。

## 既定OFFの試作と実OS検証

製品のbuilderは新runtimeを選ばない。Windowsでstock Electronを起動できなければ能力なし/追加取得0を維持する。内部helperの `--offline-runtime` はstdio用のCLI引数を切り替えるだけで、token/ACL/Jobを変えない。renderer/IPCへ実行pathや引数の指定を追加しない。

手動workflowの `verification=windows-runtime` だけで試作をビルドする。このscopeでは既存のpackage jobを明示的に除外する。NSISの生成・実行・公開stepはない。runtimeはCI artifactにだけ保存し、npm/Releaseへ公開しない。

テスト制御にはRunAsNode fuseを確認したElectronを使い、隔離workerだけを試作Nodeにする。既存の境界4件、compiler1件、native registry/token1件、実runtimeの暗号乱数生成1件で、7成功・失敗0・skip0を要求する。

| 検査 | 合格条件 |
| --- | --- |
| 実startup | 同じ能力0 LPACで期限内にREADY LFを返す |
| kernel lock | 競合拒否と親死亡後の同じlock再取得 |
| 親死亡 | JavaScript owner終了後にworkerが残らない |
| 境界/予算 | 外部read/write/chmod・signal・子process・通信・環境漏洩を拒否。取消・timeout・出力・memory制限も有効 |
| 暗号乱数 | 隔離内外でsystem BCryptGenRandomが成功。実runtimeのcrypto.randomBytesも成功し、生成値は返さない |
| compiler | 固定Template `13ff059a303963e583ca1d7a7f06ca158d05ae71` の既存4成果物/全SHA-256が一致。Node 24.22.1かつElectron欄なしを実情報で照合 |
| native token/registry | AppContainer/LPACが1、capabilityCountが0。private keyのread/writeとhost persistent Environment keyのreadを拒否。隔離外の正の対照を要求し、実資格情報の値は読まない |

否定テストを削除・緩和して成功扱いにしない。失敗時もTAP・起動結果・registry検査結果を保持する。

## 製品接続と最終NSISのDoD

試作7件の成功だけではNSISへ進まない。次をすべて満たす。

- [ ] Windows実OSで試作7件が成功し、失敗/skip0。
- [ ] runtimeの実PE/SHA-256/byte数と固定ソース・patch・build条件を記録。
- [ ] Windows専用runtimeを必要時取得へ接続し、app所有descriptorで版・runtime hash・取得/展開容量・license・recipeを固定。単体64 MiB/圧縮64 MiB/展開128 MiBの既存上限を実測で確認し、超過を無視しない。
- [ ] 通常拡張は取得0、source build確認後だけ取得。共有cache、取消/破損/失敗時の作品・正常成果物保持、削除後の再取得が成功。
- [ ] Windowsの追加runtime取得量を実測して容量表示へ反映。「追加runtime 0」を流用しない。
- [ ] app側の実runtime照合/receiptを接続。Electronのversionを偽装せず、descriptor/runtime/workerの改変を拒否。署名する場合は署名後のbyte列で固定hashを作る。
- [ ] 製品経路で元のWindows native検証（取得、local/GitHub compile、共有、削除後再build、全否定テスト）が失敗/skip0。
- [ ] 以上の成功後だけ、同じheadの最終NSISを生成し、実installerから抽出したexe/ASAR/helper/descriptorで再検証。

runtimeは必要時取得とし、installerへ同梱する予定はない。Node更新時も固定commit・patch・否定テスト・4成果物・容量の再確認が必要で、未知の版へ自動追随しない。

## ローカル運用ログ（2026-11-30 JST）

- start: offline Node方式を試作。公開PR #99 headは `e279fa7ece7de01c69cf94176c18704624d764d3` で、追加候補は未公開。
- done: 固定commitからの2ソースとtag経由の取得が一致。改変済みソースと二重patchを拒否し、生成後のhashを記録。
- done: 能力0 Windows helperとCRTなしregistry fixtureをZig 0.17.1でx64 Windowsへクロスコンパイル。Node本体のWindows build/実行は未実施。
- blocked: 共有化したmacOS native初回は親死亡ケースが不成立（4成功/1失敗）。診断追加後の親死亡単独5回とnative全5件は成功、失敗/skip0。初回原因は未確定で、失敗証跡も保持。判定条件は緩和していない。
- done: Node 26の対象unit 7件成功（明示選択型native 2件はこのunit実行では未選択）。上記実native 5件と区別する。workflow YAMLと試作scopeのpackage除外も確認。
- pending: Windows実OS、必要時取得との結合、製品native、最終NSIS。Windows対応済みとは扱わない。
- blocked: [初回試作CI 46321577423](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46321577423)はNode build成功、起動probeが `0xC0000142` で不成立。否定テストには未到達で、NSIS未開始。
- start: 固定artifact再利用とconsole-free imageを用意。能力/ACL/Jobと否定テストの条件を変えずに再検証する。
- blocked: [再検証CI 46324831151](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46324831151)はconsole初期化を越えたが、Nodeの `ncrypto::CSPRNG(nullptr, 0)` のassertで終了（134）。暗号乱数のseed確認は無効化しない。native fixtureからWindowsのsystem RNG APIを隔離内外で比較し、値を返さず成功/失敗と能力0を診断する。

- blocked: [BCrypt修正CI 46354730876](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46354730876)は能力0でstartup/拒否/親死亡/予算/暗号乱数が成功し、7件中6成功・1失敗・skip0。実compileだけがwithout-intlによるUnicode property regex未対応で失敗。small-icuへ変更し、新buildを要求する。Node本体は65,543,680 bytesだったが、small-icu版の実容量は別途測定する。

- blocked: [small-icu CI 46358112732](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46358112732)も6成功/1失敗/skip0。Unicode正規表現は通過したが、Nodeがcompiler外の親package.jsonを読もうとしてLPACで拒否された。Windowsの固定compiler内にapp所有のpackage.jsonを置き探索を閉じる。親directoryのread ACLは追加しない。
- measured: small-icu runtimeは73,725,440 bytes（約70.31 MiB）で、単体64 MiB上限を6,616,576 bytes超える。製品接続前に上限への対応が必要で、無視して採用しない。製品経路/最終NSISは未実施。

## rollback

試作失敗時は能力0/Windows未対応/取得0を維持し、能力付与で回避しない。実験scopeを選ばず、必要なら試作差分をrevertする。将来の製品接続時も `TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0` を明示して再起動すればsource buildを停止でき、保存済みschema2作品・source・正常成果物を保持する。結果が揃うまでPR/IssueはDraft/openとする。

- done: [RNG診断CI 46354314991](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46354314991)で、隔離内外のBCryptGenRandom/ProcessPrngがともにstatus 0。LPAC=1、capabilityCount=0を確認。旧Nodeは引き続きCSPRNG assertで停止し、否定テストには未到達。固定binaryのimport tableにはbcrypt.dllがなく、OpenSSLのcompile-time経路を既存のBCryptへ固定する候補を準備。新ソースは3ファイル、実crypto.randomBytes検査も追加する。
