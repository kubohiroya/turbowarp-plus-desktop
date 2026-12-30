# Desktop の権限境界

[Desktop #4](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/4) で、製品ホストと拡張の境界を検証する。

## 画面と preload

通常の BrowserWindow は [AbstractWindow](../src-main/windows/abstract.js) の sandbox、context isolation、Node integration 無効を使う。既存ウィンドウを引き取る場合は、作成時の設定も個別に確認する。

| 画面 | ソースで確認した接続 |
| --- | --- |
| 標準・Plus editor | `tw-editor` の固定エントリー。専用 preload と main frame に限定した IPC。作品・外部 YAML はハンドルで参照し、素材転送・配置保存は起動設定で有効にする。 |
| アドオン設定、Desktop 設定、About、プライバシー、移行・更新、アクセス・権限確認 | 同梱ページと用途別の preload。ウィンドウをまたぐ editor IPC は公開しない。 |
| Packager とプレビュー | Packager は `tw-packager` と専用 preload を使い、選択元 editor から MessagePort で作品を受け取る。プレビューは別の BrowserWindow で preload を外す。 |
| 拡張の文書・データプレビュー | 文書は `tw-extensions` と文書用 preload を使う。データプレビューは `data:` と用途専用のウィンドウ設定を使う。 |
| editor の別窓 | バックパック、ステージ、スプライト一覧、プロパティ、コード、ブロックパレット、ペアプログラミング、変数一覧、チャット、エラー・警告、サーバー用プログラム、編集パネルは、それぞれ固定した Plus の同梱ページと共通の窓操作専用 preload を使う。 |

セッションの権限チェックとナビゲーションの委譲は [main の初期化](../src-main/index.js)、独自プロトコルと MIME は [protocols.js](../src-main/protocols.js) で管理する。

## editor の別窓

開発起動時は `TW_PLUS_DESKTOP_RENDERER=1` で Plus renderer を有効にする。スプライト一覧、ブロックパレット、ペアプログラミング、変数一覧、チャット、エラー・警告、サーバー用プログラム、編集パネルの別窓は既定で有効。他の画面は表のフラグで有効になる。切り戻し時はスプライト一覧なら `TW_PLUS_DESKTOP_TARGET_PANELS_POPOUT=0`、ブロックパレットなら `TW_PLUS_DESKTOP_PALETTE_POPOUT=0`、ペアプログラミングなら `TW_PLUS_DESKTOP_PAIR_POPOUT=0`、変数一覧なら `TW_PLUS_DESKTOP_VARIABLES_POPOUT=0`、チャットなら `TW_PLUS_DESKTOP_CHAT_POPOUT=0`、エラー・警告なら `TW_PLUS_DESKTOP_PROBLEMS_POPOUT=0`、サーバー用プログラムなら `TW_PLUS_DESKTOP_SERVER_COMPILER_POPOUT=0`、編集パネルなら `TW_PLUS_DESKTOP_PANEL_POPOUT=0` を指定し、他の画面なら対象フラグを外してアプリを再起動する。

| 画面 | 起動フラグ |
| --- | --- |
| バックパック | `TW_PLUS_DESKTOP_BACKPACK_POPOUT=1` |
| ステージ | `TW_PLUS_DESKTOP_STAGE_POPOUT=1` |
| スプライト一覧 | 既定で有効 |
| スプライトプロパティ | `TW_PLUS_DESKTOP_TARGET_PANELS_POPOUT=1` |
| コード | `TW_PLUS_DESKTOP_CODE_POPOUT=1` |
| ブロックパレット | 既定で有効 |
| ペアプログラミング | 既定で有効 |
| 変数一覧 | 既定で有効 |
| チャット | 既定で有効 |
| エラー・警告 | 既定で有効 |
| サーバー用プログラム | 既定で有効 |
| 編集パネル | 既定で有効 |

- editor の main frame、固定 URL（新旧レイアウトの値 `twPlusStandardLayout` だけは切り替えを許す）、`tw-editor://.` の origin を照合した IPC で、画面の種別と UUID の組を一度予約する。予約は5秒で失効する。1 editor あたりコードは2枚まで、他の別窓は種別ごとに1枚まで開ける。
- Electron の `setWindowOpenHandler` は `about:blank`、予約した名前、POST 本文のない要求の組を確認する。main が種別に対応する同梱ページと予約 UUID を設定し、接続後は共通 renderer が子の `opener` を外す。
- 編集パネルは Dockview が自分でウィンドウを開くので、予約を使わない。main は editor の URL と、スクリプトのない同梱ページ `dockview-popout.html` への要求だけを確認して許可し、最初の読み込みの後の移動を止める。開いたのが editor の main frame でなければ（埋め込みフレームなど）、読み込みの前にウィンドウを破棄する。中身は editor が書き込むため、`opener` は残る。別 origin のフレームからは、`opener` を通じて親の `EditorPreload` を読めない。枚数の上限はない。
- 子では別窓、外部遷移、renderer による権限要求を拒否する。例外はチャットのクリップボードへの書き込みだけで、招待リンクのコピーに使う。読み取りは拒否する。子の preload は窓の状態取得・最大化・最小化・復元と状態通知を提供する。操作時は送信元フレームと固定 URL を照合する。親の再読み込みや終了で予約と子を破棄する。

保存では、GUI が作品を書き出す前に Desktop のファイルハンドル（`createWritable`）が Editor の `flushPendingSurfaceEdits` を待ち、別窓に残る未反映の編集を回収する。回収に失敗した場合は書き込まず、GUI の保存エラーとして表示する。標準 renderer では何もしない。

拡張のカタログ掲載・Loader の実行承認・OS のメディアやクリップボードの許可はそれぞれ別の判断。承認済みの非サンドボックス拡張は editor の Web コンテキストで動作するため、editor が公開する用途別 API も main のハンドルと引数で権限を限定する。

作品フォルダの改名（`EditorPreload.projectFolderRename`、[#681](https://github.com/kubohiroya/turbowarp-plus-editor/issues/681)）も、Renderer からパスを受け取らない。main が OS のフォルダ選択で利用者に対象を選ばせ（これが確認になる）、選ばれたフォルダの名前が Renderer の伝えた今の名前と一致するときだけ、同じ親フォルダの中で新しい名前に変える。新しい名前は保存用の別名の規則（英数字・`-`・`_`・`.`、100 文字まで）に限り、既にある名前やホームフォルダ・ルートは断る。改名後は古いハンドルが使えなくなるので、Editor は利用者に新しいフォルダを開き直してもらう。

作品フォルダのファイルを OS の既定のアプリで開く操作（`EditorPreload.openProjectFile`）も、Renderer からはフォルダ内の相対パス、サイズ、更新日時だけを受け取る。Electron は、Renderer がフォルダを読むときの権限確認で、利用者が選んだ（またはドロップした）フォルダのパスを main に伝える。main はそのフォルダの中に実在し、サイズと更新日時が一致する通常ファイルだけを開く。リンクは実体の場所と名前で判断する。開く種類は画像・音・動画・テキスト・PDF の一覧（[project-file-opener.js](../src-main/project-file-opener.js)）に限り、スクリプト、実行形式、書庫、拡張子のないファイルは開かない。権限確認にはウィンドウの情報がないため、フォルダの記録は editor のウィンドウで共有する。既定で有効。`TW_PLUS_DESKTOP_OPEN_PROJECT_FILE=0` で止める。

## macOS の回帰テスト

[開発手順](../README.ja.md) に従って Plus renderer と Electron を準備する。テストは固定 Editor の checkout にインストールした Playwright を使用する。

```sh
expected=$(git ls-remote --exit-code https://github.com/kubohiroya/turbowarp-plus-editor.git refs/heads/main | cut -f1)
test -n "$expected" || exit 1
work=$(mktemp -d)
python3 test/project-process-fixture.py "$work/fixture.sb3"
E2E_EXPECT_SITE_REVISION="$expected" TW_PLUS_TEST_EDITOR_CHECKOUT=/absolute/path/to/editor TW_PLUS_TEST_SB3="$work/fixture.sb3" \
  node --test test/editor-popouts.macos.test.js
```

起動前に、指定した Editor SHA を Desktop の固定設定、使用する checkout、実際に配信する renderer の `build-info.json` と照合する。過去版を再現する場合は、その完全な SHA を明示して結果を区別する。

実 Electron の BrowserWindow を非表示で起動し、OS のフォーカスを切り替えずに確認する。配信された renderer のリビジョン、既定 OFF、予約なしの別窓、サブフレーム、無効・別種別・使用済みのチケット、各画面の UI からの起動、子の隔離とナビゲーション拒否、コード別窓の予約上限、親の再読み込みによる終了を検証する。編集パネルでは、埋め込みフレームからの開窓の拒否、連続して開いた窓の終了、無効化、別窓でのブロック・コスチューム・音の編集と保存した SB3 の内容も検証する。また、スプライト設定の別窓で確定前の値を残したまま親から保存し、保存した SB3 にその値が入ることを検証する。

画面付きで確認する場合は、上記のコマンドに `TW_PLUS_TEST_SHOW_WINDOWS=1` を追加すると、通常の Desktop エントリーポイントから実ウィンドウを表示する。親子のフォーカス切り替え、Electron の最大化・最小化とそれぞれの復元イベント、コード別窓の「もう一枚開く」と2枚の上限を検証する。
