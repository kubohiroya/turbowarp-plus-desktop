# ソースビルドツールの必要時取得と追加実行環境

対象は [Desktop #67](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/67) と [Toolchain #103](https://github.com/kubohiroya/sb3-toolchain/issues/103)。main `585d9b70534aefd1d600ee79ce9ec6c755e1633a` の同梱方式に対する後続候補。以下のローカル検証を、公開・ネイティブCI・署名済み配布物の検証と区別する。

## 分割と依存

| 順序 | ブランチ | 内容・依存 |
| --- | --- | --- |
| 1 | `feat/extensions/on-demand-toolchain` | 必要時取得・容量表示・cache管理、macOS x64/Rosetta検証、Intel CI。mainから分岐 |
| 2 | `feat/extensions/linux-source-sandbox` | LinuxのLandlock/seccomp backendと製品native検証。1に依存 |
| 3 | `feat/extensions/windows-source-sandbox` | WindowsのLPAC/job backendとWindows native配布CI。2に依存 |

既定ONと明示0による切り戻しを維持する。未対応OSで無制限のNodeへfallbackしない。Toolchain 0.31.3、Manifest 0.9.1、Rolldown 1.3.4、Electron 43.8.4、Editorの固定先は変更しない。新しいnpm packageやrepositoryを作らない。

## 利用者の操作と取得

通常の公開拡張利用では取得しない。GitHubの「ソースを取得してビルド」、またはローカル開発フォルダのソースビルドの確認後に取得する。GitHub画面とローカル確認に、展開後の共有ツール・今回必要な取得量・取得/展開ファイルの容量上限を表示する。再試行は同じ操作から行い、取消・失敗では作品と前回の正常成果物を保持する。

現在のmacOS/Linux製品経路はElectronのNodeモードを再利用し、専用Nodeの追加取得は0 bytes。`additionalRuntimeDownloadBytes` はそのまま0とし、コンパイラーの取得は `toolDownloadBytes` に分ける。取得済みツールは複数拡張で共有する。GitHub画面の削除操作は共有ツールだけを消し、次のビルド時に固定版を再取得する。使用中は削除を拒否する。

アプリに同梱するのは固定descriptorと小さなnative helper。compiler本体をinstallerへ同梱しない。初版の配信先案はDesktop repositoryの `toolchains-v1` prerelease。asset名にplatform・architecture・archiveのSHA-256を含め、同じ名前の差替えを行わない。公開は別の明示承認後に行う。

descriptorはアプリ側で所有し、版、npm archive SRI、recipe、Electron版、全ファイルの名前・サイズ・SHA-256、取得URL・圧縮サイズ・SHA-256を固定する。licenseとpackage metadataもファイル一覧の対象。任意のプロジェクトconfig、lifecycle、pluginは実行しない。

配信形式はgzip圧縮した `TWCP1` コンテナー。配信物に展開先のpathを持たせず、descriptorの順序とサイズどおりにだけ書き出す。固定HTTPS URL、限定したGitHub asset CDNへのredirect、60秒、圧縮64 MiB・展開128 MiB・4096ファイル・単体64 MiBの上限を適用する。余剰・欠落・破損・link・不正な名前は拒否する。取得時は認証情報を送らない。

compiler-lockは取得物から採用せず、アプリのdescriptorから作る。private stagingへ書き出し、全hash照合後にrenameする。以後も使用前に全ファイルを照合する。cacheのpathはOS実体へ正規化し、macOSの `/var` aliasでも同じ隔離境界を使う。

## cacheの範囲と寿命

Desktop共有data root内の `extension-tools-v1/<platform>-<arch>/` を使う。rendererへpathを渡さない。platform/architectureごとに現在の固定payloadを1世代だけ保持し、拡張ごとの依存cacheは作らない。更新にはアプリ側descriptorの更新が必要。更新時は旧payloadを破棄して取得するため、旧版へのアプリrollback時にも取得が必要になる場合がある。作品の埋込済み成果物はその影響を受けない。

取得・ビルド・削除は共通のkernel file lockで直列化する。POSIXはfcntl、WindowsはLockFileExを使う。lockファイル自体は削除せず、helperまたは親の異常終了で所有権が解放される。PIDファイルの古さを推測してlockを消す方式は使わない。途中のdownload/stagingは次の排他的操作で回収する。

1環境のdownload/stagingのファイル内容は最大約193 MiB。容量表示と計測はファイル内容のbyte数で、filesystemのallocation block・directory metadata・OS file cacheは含めない。WindowsのOS管理AppContainer profileも、compiler cacheと区別して実OS検証時に確認する。RSS計測はworker単体であり、アプリ全体の物理peak RAMではない。

## 実行境界

macOSは既存sandbox-execを維持し、Rosetta用にApple提供の `libRosettaRuntime` 1ファイルの読取りだけを追加した。独立native watchdogがwall deadlineとRSSを監視する。親の制御pipeが閉じた場合もworkerを停止する。対象PIDの開始時刻を照合し、再利用されたPIDを終了対象にしない。

Linux候補はLandlock ABI 3以上、no_new_privs、seccompを要求する。compilerと固定Electron・必要なsystem libraryだけを読取り許可し、書込み・metadata変更・socket・process生成・外部signal・ptrace等を拒否する。未知の新しいsyscallは許可しない。専用Node、Docker、user namespaceを必須にしない。CPUと出力・wall time・RSSに上限を設け、親の死亡はPDEATHSIGで処理する。Landlockが制御しないstat等のmetadata照会はファイル内容の読取りと区別する。要件を満たさないkernelではcapabilityを出さない。

Windows起動修正候補はnetwork/COM capabilityを持たないLPACとJob Objectで、registryRead 1個を検証したが、後述の否定テスト不成立により不採用とし能力を0個へ戻す。Windowsは未対応として扱う。compilerと固定runtimeファイルだけにread/execute ACLを付け、子processを禁止する。継承handleはstdin/stdout/stderrだけ。通常のstderrはNULへ捨て、信頼するテスト呼出しだけ最大4096 bytesを採取する。suspendedで起動してjobへ所属させてから再開し、process数・commit memory・CPU・wall timeを制限する。helper終了・親死亡時はjob全体を終了する。固定の専用AppContainer profileを再利用し、ビルドごとにprofileを増やさない。LPACでElectronが起動できるかも実OS CIの受け入れ対象であり、通常tokenへ切り替えて通さない。

Windowsの起動APIが要求するOS由来のLOCALAPPDATAは、隔離process初期化の明示的blockにだけ含める。固定bootstrapがworker/依存のimport前に削除し、compilerと拒否canaryにその値が残らないことを環境検査で確認する。HOME・PATH・APPDATA・USERPROFILE・token・sourceの絶対pathは渡さない。起動失敗時に能力を追加するfallbackは置かない。Windows試作は固定Node 24.22.1を使うが、製品への必要時取得は未接続。単体64 MiB超過への対応と実runtime/容量表示の接続を含むDoDは[試作の説明](windows-offline-runtime.md)を参照。試作成功だけで製品能力を出さない。

macOS/LinuxのRSS制限は観測後の終了であり、allocation時点の厳密なRAM上限ではない。Windowsはjobのcommit制限を別途使う。全環境で入力snapshot以外のproject path・home・token・親環境変数をworkerへ渡さない。

## 検証済みの範囲

| 環境 | 現在の証拠 | 未完了 |
| --- | --- | --- |
| macOS arm64 | 実Electronのheadless native 5件、同梱runtimeの8件、新製品renderer/IPC/Loaderの保存再読込みが成功 | 配信asset/署名済み配布物の確認 |
| macOS x64 | Rosettaの5件/既存8件に加え、物理Intel `macos-15-intel` の5件成功・skip 0 | 配信asset/署名済み配布物の確認 |
| Linux x64 | 最終AppImage展開後のASAR/同梱Electronで5件成功・skip 0、4成果物hash一致 | 署名済み安定版・live配信 |
| Windows x64 | [能力0 LPACのoffline runtime試作](windows-offline-runtime.md)は7成功/失敗0/skip0、4成果物hash一致。製品接続候補はWindows専用flag既定OFF、実OS検証待ち | runtime約70.31 MiBから不要機能を除く新buildの実測と64 MiB以内確認、必要時取得/cache/容量/実体照合の製品接続、製品native、最終NSIS |

macOSの5件は、kernel lockの競合/親死亡復旧、main死亡時のworker停止、範囲外read/write/chmod・signal・process・network・環境漏洩の拒否、timeout/取消/出力/RSS制限、必要時取得からlocal/GitHub snapshotのcompile・共有・削除後再取得を含む。取得経路は固定archiveを返すテストbrokerであり、公開CDNからのlive取得成功を意味しない。Template commitは `13ff059a303963e583ca1d7a7f06ca158d05ae71`。arm64/x64の全4成果物hashは一致し、既存の公開Toolchain/製品検証の値とも一致した。

| 実測byte数 | arm64 | x64 / Rosetta |
| --- | ---: | ---: |
| 初回の配信ファイル | 8,958,717 | 9,545,966 |
| compiler本体の展開内容 | 22,386,873 | 23,497,214 |
| lockを含む共有cache | 22,430,313 | 23,540,642 |
| 取得・展開の最大ファイル内容 | 31,389,030 | 33,086,608 |
| 再build/別拡張の追加取得 | 0 | 0 |
| 専用Nodeの追加取得 | 0 | 0 |

初回workerの観測RSSはarm64 85,196,800 bytes、x64 105,164,800 bytes。Rosettaの時間・メモリは物理Intelの測定値ではない。詳細は [macOS証拠](evidence/on-demand-extension-tools-macos.json) を参照。

通常の差分検証は `node --test test/standard-extension-tool-cache.test.js test/github-extension-source-jobs.test.js test/github-extension-source-install.test.js test/local-extension-development.test.js test/local-extension-feedback.test.js test/source-build-capability.test.js`。nativeは固定Template checkoutを `TW_PLUS_SOURCE_PRODUCT_TEMPLATE` へ指定し、prepare後に `npm run test:source:native` を使う。CIでは実行を要求し、未設定によるskipを成功扱いしない。GUI・OS入力・Docker GUIは使わない。

物理Intelの[CI 46224637147](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46224637147)はhead `318dc3353bee7a6ff754504a0fe05449f9457540` で成功した。全4成果物hashはarm64/Rosettaと一致。CIの圧縮配信ファイルは9,736,647 bytesで、ローカルの圧縮器による上表の値とは異なる。descriptorとarchiveは常に同じCI生成物を組にし、圧縮結果の違いを無視したhash差替えをしない。同じrunの新macOS製品はoverlayなしで導入、cache削除後のschema2再読込み/再保存も成功した。

OS境界だけの再検証は、既存配布物workflowの `verification=native` と `native_platform=linux/windows/intel/all` を使う。`prepare:source-check` はDesktop lockから抽出したregistry依存だけをinstallし、Editor/GUIのGit依存を取得しない。通常利用のinstallは上書きしない。D3 fixtureだけは `verification=d3` を選ぶ。native失敗時のstderrは信頼するテスト呼出しに限り最大4096 bytesを採取し、製品のIPCには渡さない。Linuxの固定起動canaryはpolicyを変えずに失敗箇所を記録する。

## 受け入れと公開前の条件

- [x] 必要時取得、hash/容量の二重確認、取消/失敗/再試行、共有/削除をローカルで確認。
- [x] macOS arm64とx64/Rosettaの実compileとOS境界、親死亡時の停止を確認。
- [x] Linux/Windows helperのクロスコンパイルと、ネイティブ製品CIの候補を準備。
- [x] 物理Intelの実OS CI成功、未対応hostでの能力拒否。
- [ ] Linux、Windowsの実OS CIで隔離/compileが成功。
- [x] 新macOS製品renderer/実preload/IPC/Loaderでcache削除後も保存済みschema2作品を再読込みできる。
- [ ] 署名後もhelperと固定hashが一致すること。署名によるバイト列変更を無視しない。現時点のローカル証拠は署名済みinstallerの受け入れを含まない。
- [ ] 配信asset/descriptorを同じCI生成物から公開し、live取得・hash・licenseと配布容量を照合。
- [ ] 実OSごとの容量表と残条件をIssueへ反映。#67/#103は残条件がある間openを維持。

切り戻しは `TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD=0` を明示して再起動し、必要時取得とsource jobを止める。GitHubだけ止める場合は `TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD=0`。source・作品・正常成果物・receiptを保持する。cache削除は上記の限定操作で行い、公開assetやtagを削除して切り戻さない。

根拠: [Landlock仕様](https://www.kernel.org/doc/html/latest/userspace-api/landlock.html)、[MicrosoftのLPAC作成仕様](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)、[GitHubのIntel runner仕様](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。

Linuxの[限定CI 46226626855](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46226626855)では、公式Electron 43.8.4のRunAsNodeとnative helperで拒否canary、親死亡、取消/制限、必要時取得、local/GitHub snapshot compile、cache削除・再取得の5件が成功した。全4成果物hashは物理Intel/arm64/Rosettaと一致。初回archiveは10,156,386 bytes、payloadは25,445,179 bytes、lock込みcacheは25,488,621 bytes、一時領域は論理file bytesで35,645,007。再build/別拡張の追加取得と専用Node取得は0。短いworkerのRSSはsamplingで見逃すため観測値を真のpeakとして扱わない。修正前に失敗したAppImage全体jobの成功を代用するものではなく、最終製品受け入れは残条件とする。

### 最終配布物からの検証候補（2026-11-29）

AppImageは固定のextract操作、NSISはlock済みbuilderの7zipで展開し、installer自体は起動しない。展開後のRunAsNode fuse、全top-level main JS、renderer build-info、compiler未同梱、同時生成descriptorとhelper hashを照合する。その配布物のElectronをテストhostにも使い、app.asar内のbroker/cache実装でnative受け入れ、必要時取得、local/GitHub compile、全4成果物hash、cache削除後の再取得を確認する。取得先は引き続き固定archive fixtureで、CDN live取得とは区別する。署名済み安定版の検証を済ませた意味ではない。

ローカルではmacOS arm64の公式ElectronとASAR fixtureでnative 5件・fail/skip 0、および梱包後helper改変の拒否が成功した。これはLinux AppImage/Windows NSIS実物の成功ではない。回帰harnessからのNODE_TEST_CONTEXT継承によるnested testのskipを除去し、外側sandboxがloopback対照サーバーを拒否した試行は成功結果に含めない。実OSの配布物検証は `verification=package` と `package_platform=linux/windows` で一方ずつ実行し、従来のmacOS検証を繰り返さない。Windowsの依存install停止の切り分け用にforeground scriptログと12分のstep上限も設ける。失敗時も残るnative証跡をuploadする。

切り戻しは検証script/CI設定のcommitをrevertする。source・作品・正常成果物に変更はなく、機能全体の停止は既存の明示0を用いる。配布物CIの完了前は最終配布物を検証済みにしない。

Linuxの[最終AppImage CI 46229919188](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46229919188)はhead cb291a301126be13d2e524e0533035509e04894bで成功。生成済みAppImageを展開し、ASAR内のmain実装・renderer build-info・descriptor/helper hashと、実同梱Electronのnative 5件（fail/skip 0）を確認した。全4成果物hash、compiler未同梱、cache削除後の再取得も成功。AppImageは196,633,100 bytes、SHA256は79e438591645cdf1efd49b45f8bd489c4b02e876f6b6889a562185b60424ad62。[証跡](evidence/final-product-linux.json)と[開発用artifact](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46229919188/artifacts/15297414339)を保持する。署名済み安定版・CDN live取得・GUI操作の成功を意味しない。以降のこの結果追記はdocsのみで実行済みcodeを変更しない。

Windowsの[限定CI 46227599765](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46227599765)は2件成功・3件失敗・skip 0。cache guardのbinary stdoutとCreateProcessWの環境前提は解消したが、固定Electron 43.8.4はworker import前のWSAStartupで10107を返して停止した。[libuvの初期化](https://github.com/libuv/libuv/blob/v1.52.1/src/win/core.c#L166-L208)は[Winsock初期化](https://github.com/libuv/libuv/blob/v1.52.1/src/win/winsock.c#L70-L123)を必須としている。これはNode初期化段階の失敗であり、compilerやproject scriptを実行できた証拠ではない。可否判定も同じLPAC内で固定runtimeを起動してREADYを確認する方式にし、不成立時は取得前に能力を拒否する。当該CIではregistry/network capability追加、通常token、OS設定の変更による回避は行っていない。Windows対応はblockedとして保持し、次の境界設計でも既存の範囲外データ・書込み・network・子process・資源制限canaryを受け入れ条件にする。

最後の[Windows CI 46227848861](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46227848861)（実行head `1a9e64291ad1646b11af5cbc598224621bf6b9c3`）で、`available=false`・`capabilityMatchesRuntime=true`・`toolDownloads=0`を確認した。native本体は2件成功・3件失敗・skip 0で、Windows対応はblockedのまま。初回NSIS job 141226847318も依存install中のまま約45分でcancelled（workflow上限45分）となり、最終製品の受け入れには未到達。この結果追記はdocsのみの変更であり、実行済みcodeを変更しない。

### Windows起動修正候補の追加境界検証

WSAStartupの初期化を通す候補として、MicrosoftのDeriveCapabilitySidsFromNameで固定registryRead SIDを1個だけ解決し、LPACのtokenへ指定する。これはnetwork/COM capabilityではないが、名前だけでsystem keyのみ・read-onlyを保証しない。既存ACLが許す別のhost registry keyのread/writeに到達する可能性がある。host registryのACL自体は変更せず、通常tokenへの切替やnetwork/COM capability追加もしない。既存のstdin/stdout/stderrを使い、固定Electronが対応する--no-stdio-initでNULの再初期化を避ける。

追加のnative C canaryはCIだけで一意のfake credential registry keyを作成し、未隔離のpositive oracleで存在とread/write可能性を確認する。同じ製品helperのLPAC下では、LPAC token・registryRead 1個だけを検査し、そのprivate keyのread/writeと実ユーザーのpersistent Environment keyのreadを拒否できることを要求する。値の実データや本物の資格情報は読み取らない。fake keyはafter処理で削除する。既存の範囲外file・network・子process・環境変数・親死亡・取消/資源制限・compile/cache受け入れも保持する。native 6件がfail/skip 0にならなければ最終NSISの検証へ進めず、Windowsを対応済みにしない。

このcapability変更は個別承認後に実OSで検証し、否定テスト不成立のため不採用として撤回した。クロスコンパイルの成功だけをWindowsでの隔離成功とは扱わない。失敗時はcapability変更をrevertしてWindowsの能力を停止し、source/作品/正常成果物を保持する。

参考: [MicrosoftのSID生成API](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-derivecapabilitysidsfromname)、[ChromiumのLPAC設計](https://chromium.googlesource.com/chromium/src/+/main/docs/design/sandbox.md)、[固定Electronのstdio初期化分岐](https://github.com/electron/electron/blob/v43.8.4/shell/app/node_main.cc#L189-L205)。

承認後の[Windows CI 46229929238](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46229929238)では、registryRead 1個のLPACでNode起動と取得0の可否判定が成功した。native全体は2件成功・4件失敗・skip 0。ESM loaderがドライブ直下をrealpathで再走査してEPERMとなり、registry canaryもDLL初期化失敗で判定に未到達。root/祖先のACLを広げず、brokerが正規化しlinkを拒否した固定closureだけをpreserve-symlinks/mainで読む候補にする。C canaryは既に許可されるcompiler fixture内に配置する。いずれも追加capabilityやhost ACL変更は伴わず、同じ拒否テストを再実行する。最終NSISの開始条件は未成立。

[Linux最終AppImage CI 46229919188](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46229919188)（head cb291a301126be13d2e524e0533035509e04894b）は生成ファイルの展開後、ASAR内実装と実同梱Electronで5件成功・fail/skip 0。Windowsの[再検証 46230132564](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46230132564)は4件成功・2件失敗で、親死亡時の停止と実compile/cache lifecycleは通った。通信canaryがOSの即時errorを返さずtimeoutになったため、未隔離の接続成功を先に確認し、隔離接続の到達0を上限時間付きで検査する。native registry fixtureはDLL初期化失敗で判定に未到達のため、CRT依存を除いて切り分ける候補として、同じregistry read/write拒否とLPAC tokenをWin32 APIだけで検査するentryへ変更する。拒否条件・権限は追加/緩和せず、全6件が通るまでNSISを開始しない。

### registryRead候補の不採用とrollback

[Windows CI 46231083259](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46231083259)（head 11d4c88fd8db4978da7a941d3c41cfde2b928f87）は5件成功・1件失敗・skip 0。Node起動、file/network/process/env拒否、親死亡、資源制限、実compile/cache再取得は通った。LPAC=1・registryReadだけ=1も確認でき、fake private keyのread/writeはERROR_ACCESS_DENIED（5）だったが、ホストのpersistent Environment keyをKEY_QUERY_VALUEで開く操作がERROR_SUCCESS（0）となった。実際の環境変数値や本物の資格情報は読み取っていない。

これは採用条件の不成立であり、拒否テストを緩めずregistryReadをtokenから除去する。Windowsのfactoryは同じLPACで固定runtimeが起動できなければ取得前にnullを返す。候補の起動成功をWindows対応済みとは扱わない。全否定テストの成功条件を満たさないため最終NSISは開始しない。追加capability、通常token、host registry ACL変更へも進まない。Windowsの境界方式は未解決のためPR/Issueをopenで保持する。

撤回後の[Windows CI 46231465583](https://github.com/kubohiroya/turbowarp-plus-desktop/actions/runs/46231465583)（head e6fe2ffcddf13ee1d8fc299955b389724d003546）でavailable=false・capabilityMatchesRuntime=true・toolDownloads=0を確認した。LPAC=1、registryReadなしのtokenでprivate keyのread/writeとpersistent Environment keyのreadはいずれも拒否（5）に戻った。Node起動はWSAStartup 10107で停止するためWindows受け入れは未達で、全体の2成功・4失敗・skip 0を成功扱いしない。この最終結果追記はdocsのみで、撤回確認済みの実行codeを変更しない。
