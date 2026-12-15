# CLAUDE — pugillares

時間が来ると消える書き捨てのエディタ（編集用のスクラッチパッド。メモ帳の置き換えではない — spec 01 D3）。
Windows と Mac（spec 01 D4）。前身は `trashnote.html`（ブラウザ 1 ファイルの TrashNote。2026-12-10 にリポジトリから外した — `git show 7fb14c1:trashnote.html` で読める）。
そこへ 3 つを足す: 残したいものはアーカイブとしてファイルにする / MCP サーバとして AI から操作できる /
AI から JSON Schema を渡されると入力フォームになる。

名前は古代ローマの蝋板（pugillares — 書いては平らに均して消す手帳）から。副題は「消える書き捨てエディタ」（spec 01 D18）。
GitHub: `betyourluck/pugillares`（公開）。

## 北極星

**VS Code より軽く起動し、メモ帳より壊れず、要らないものは勝手に消え、要るものだけが残る。**
動機は利用者の言葉で: VS Code は IDE に傾きすぎて起動が重い / 秀丸エディタは今の用途に合わない /
Windows のメモ帳はバグが多く機能が少ない。

機能を足すほど VS Code に近づく。機能の追加は、起動の軽さを損なわないかで判断する
（起動時間の目安は **この機械で入力できるまで 1.1 秒** — spec 01 D9。測り方は `bench/p0-startup/measure.ps1`）。
**見た目と速さは釣り合いを取る。ただし見た目のために速さをおろそかにしない**（spec 01 D10）。利用者の言葉:
「完全に速さをとると言うよりデザインと速さはバランスを取る。でも見た目にこだわり速さをおろそかにしないという意味です」。
1.1 秒は関門ではなく目安。見た目の工夫が時間を食うときや目安を超えたときは、何に何 ms 使ったかを示して利用者と決める。

## アーキテクチャ

- **Tauri 2 + React（画面）+ Rust（バックエンド）**（spec 01 D6・D8）。エディタ部品は CodeMirror 6（D7）。
- メモは Rust 側（`app_data_dir/notes/` に 1 メモ 1 ファイル）。期限切れを決めるのは Rust だけ。identifier は
  `jp.outcasts.pugillares` でこれ以上変えない（spec 01 D32 — 配布の前に D13 の `dev.pugillares.app` から一度だけ変えた。形は data_contract の NoteStore）。
- MCP は GUI のプロセスの中の Streamable HTTP（`127.0.0.1:39643/mcp`、鍵・Host・Origin を確かめる — spec 03 D2）。
  tailnet から使うときは `tailscale serve` で中継し、`mcp.json` の `allowedHosts` に MagicDNS 名を書く（D6。bind は変えない）。
  AI は読むことと新しいタブに書くことだけ（D1）。形は data_contract の `McpServer`・`McpTools`。

## 掟

- **実装の前に調べる。** spec・data_contract・既存コードを読み、調べるだけのターンを 1 回置いてから書く。
- **名詞と型は data_contract.yaml が正本。** コードより先にそこを変える。
- **撤去・改名したら、その名前で全台帳（CLAUDE.md / specs / data_contract.yaml / doc comment）を grep して回収する。**
  機能が着地したら「どの台帳に書いたか」を数える。
- **バグは直す前に再現するテストを書き、赤 → 緑を見てから完了とする。**
- **このファイルはルーター。** 「これを読まないと現状が分からないか」で判断し、分かるものは外へ出す。
  作業の経緯は history.md、決定の理由は specs、罠は failures.md。

## 台帳（どこに何が書いてあるか）

| ファイル | 中身 | いつ読むか |
|---|---|---|
| `CLAUDE.md` | 北極星・掟・台帳の地図・現状の要点 | 毎回 |
| `specs/NN_*.md` | 目的・接地・決定（D）・未決（U）・Phase と Done の条件 | その機能に触るとき |
| `data_contract.yaml` | 名詞・型・コマンド・保存の形の正本 | 型やコマンドに触るとき |
| `failures.md` | 踏んだ罠（症状 → 真因 → 処方 → 一般化） | 同じ形の問題に当たったとき |
| `history.md` | 作業ログ（追記専用） | 経緯を知りたいとき |
| （外した）`trashnote.html` | 前身。挙動の要点は spec 01「前身の挙動」と棚卸し、保存の形は data_contract `predecessor_trashnote`。本体は `git show 7fb14c1:trashnote.html` | 要点で足りないとき |
| `app/` | 製品。画面（`src/`）と Rust（`src-tauri/`） | 実装するとき |
| `bench/p0-startup/` | spec 01 P0 の計測用アプリ（6 種類）と台本（`build-all.ps1`・`measure.ps1`）・結果（`results/`） | 計測をやり直すとき |
| `bench/app-startup/` | 製品の起動時間の台本（`build.ps1`・`measure.ps1`、Mac は `measure-mac.ps1`）・結果。計測用の identifier で利用者のメモに触らない | 機能を足して起動時間を確かめるとき（D9） |
| `.github/workflows/macos.yml` | Mac の確認（spec 01 D5）: macOS ランナーで型・テスト・clippy・ビルド・起動時間・窓の写真。結果は Actions の成果物 `macos-startup` | Mac で通るかを見るとき |
| `.github/workflows/ci.yml` | Windows の確認（spec 01 D31）: 型・画面のテスト・Rust のテスト・clippy・ビルド。push と pull request | Windows で通るかを見るとき |
| `.github/workflows/release.yml` | 配布（spec 01 D31）: `v*` のタグか手で流すと Windows の MSI（v0.4.0 の後から。それまでは NSIS — spec 06 D10）と macOS の universal dmg を作り、Release の下書きに載せる（mac の `.app.tar.gz` は上げた後で消す）。bundle は `app/src-tauri/release/*.json` で重ねる。版は `tauri.conf.json` から決まり、タグとずれていれば最初の job で止まる（`.github/scripts/check-version.mjs` — failures #15） | 版を出すとき |
| `README.md`・`README_ja.md`・`LICENSE` | 利用者に見せる説明（英語と日本語 — spec 06 D9）と MIT | 機能を足したら **両方の** README の「できること」「使い方」「MCP」を直す |

### spec の一覧

| spec | 中身 | 状態 |
|---|---|---|
| 01 `specs/01_volatile_editor_core.md` | 揮発メモの本体（前身と同じことができる）と、エディタ部品の起動時間の計測 | rev1 Draft（P0 は Windows まで） |
| 02 `specs/02_archive.md` | アーカイブ: タブをファイルへしまい、一覧から戻す | rev3（D8〜D13。P1 Done — 実機で確かめた） |
| 03 `specs/03_mcp.md` | MCP サーバ: AI からメモを読み書きする | rev4（D1〜D10。P1〜P3 着地 — Claude Code から呼べた。D8・D9 も利用者が実機で確かめた。D10 AI に読ませないタブも P4 Done — 実機で確かめた） |
| 04 `specs/04_form.md` | フォーム: AI が JSON Schema を送ると、プレビュー側が入力フォームになり、完了で答えが AI に戻る | rev3（D1〜D6。P0〜P2 着地 — 実機で答えを受け取れた） |
| 05 `specs/05_run.md` | コードの実行: Python・Lean のタブに ▶、出力は右のペイン、AI からは確認の窓で承認して実行 | rev1（D1〜D11。P1 = spec 03 D8・D9 着地。P2 着地 — 利用者が実機で確かめた。P3 着地 — 利用者が実機で確かめた） |
| 06 `specs/06_i18n.md` | 英語の表示: 画面・トレイ・エラー文を 日本語・English に（手書きの `t()`・辞書は `locales/`）、MCP の文言は英語。README も英語と日本語 | rev3（D1〜D9。P1〜P3 Done — 実機と利用者の AI で確かめた。残りは U1 winget） |

## 現状（2026-12-15）

- **P1（揮発メモの本体）を実装した**（`app/`）。Rust のテスト 20 本・画面のテスト 13 本が緑。起動時間は入力できるまで中央値 919 ms
  （D9 の目安 1.1 秒以内）。Done の残りは、利用者が Windows の実機で使って確かめることと、Mac のランナー（リポジトリ待ち）。
- spec 01 rev1: 保持期間の起点は作成時刻（D2）/ メモ帳の置き換えは兼ねない（D3）/ Windows と Mac（D4）/
  Mac は実機が無く GitHub Actions の macOS ランナーで確かめる — ビルド・自動テスト・起動時間まで（D5）/
  Tauri 2 + 画面 + Rust（D6）/ エディタ部品は CodeMirror 6（D7）/ 画面は React（D8）/ 起動時間の目安 1.1 秒（D9）/ 見た目と速さの釣り合い（D10）。
- P0（Windows）: 温まった起動で入力できるまで約 0.95〜0.99 秒。その大半は Tauri + WebView2 そのもので、エディタ部品と枠組みでは
  見分けられる差が出なかった。差が出たのはメモリと大きさ（Monaco +49 MB・+2.76 MB、CodeMirror 6 +23 MB・+0.18 MB）。
- P0 は Windows で Done。
- P1 の設計 rev1 を利用者が採った（spec 01 D11〜D13。spec 01 P1・data_contract v3。前身の機能 22 項目の棚卸し、置き場は Rust 側の 1 メモ 1 ファイル、
  期限切れの判定は Rust だけ）。他の Tauri アプリの台帳で踏んだ罠を設計に織り込んだ。
- P0 の自分のアプリの `t_window`（約 56 ms）は内部の窓の時刻で誤りだった（failures #2）。本物の窓は約 86 ms。
- 利用者が P1 を使い「エディタはこれでよい」「Markdown のプレビューは動いた」と確かめた（2026-12-10）。
- **spec 02 P1（アーカイブ）を実装した**（rev3 — 利用者が一度形を直した、D8）: Ctrl+S でタブをドキュメント\pugillares の
  `{作成日時}_{タイトル}.{拡張子}` にしまう（タブは消える）。Ctrl+O の一覧から戻すと期限付きのタブになり、ファイルは消える。
  Rust のテスト 32 本・画面のテスト 18 本。起動時間は入力できるまで中央値 974 ms。
- **spec 03 P1・P2（MCP）を実装した**: AI は読むことと新しいタブに書くことだけ（D1）。ツール 5 本、状態欄の「● MCP」から設定の窓と登録コマンド。
  Rust のテスト 45 本・画面 20 本。起動時間は足す前と差が見分けられない（中央値 971 ms）。実行ファイルは +5.09 MB（15.25 MB）。
  P3: 利用者が登録し、Neo のセッションから呼べた。AI のタブが切り替わらず点付きで増えるのを利用者が見た。
- **spec 04 P0・P1（フォーム）を実装した**（rev2 — D1〜D6）: AI が `ask_form` で JSON Schema を送るとフォームのタブが末尾に増え（切り替えない）、
  開くと右がフォーム（`@rjsf/core` + eval なしの `@cfworker/json-schema`、lazy）・左は Schema を読むだけ。完了で答えを保存し、AI は `get_form_result`（既定で 50 秒待つ — Claude Code が約 60 秒で打ち切るため）で受け取る。
  Rust のテスト 52 本・画面 26 本。起動時間は足す前と差が見分けられない。実行ファイル 15.43 MB。P2: Neo がフォームを出し、利用者が完了し、Neo が答えを受け取れた。
- spec 02 P1 を利用者が実機で確かめた（しまう・取り消す・他の道具で開く・一覧から戻す）。気づいた小さな直し 2 つ（状態欄の失敗の色・JSON の題が `{`）は spec 02 に未決で残した。
- **見た目の小さな直し 4 つを実装し、利用者が実機で確かめた**: エディタと右のペインの間の仕切り（spec 01 D16）・状態欄の失敗は赤（D17）・
  アーカイブ一覧の題が記号だけならファイル名から（spec 02 D14）・フォームのボタンをアイコンに（spec 04 D7）。Rust 54 本・画面 31 本。起動時間は差が見分けられない。
- **タイトルバーを画面側で描き、タブ列と一体にした**（spec 01 D19。Windows は右端に窓のボタン、Mac は OS の赤・黄・緑を残す）。Rust 55 本・画面 35 本。起動時間は差が見分けられない。利用者が実機で OS のバーが消えたのを確かめた（window-state が枠の有無を戻していた罠 — failures #10）。
- **プレビューは属性の無い `<br>` だけを改行として描く**（spec 01 D20。表のセルの改行。ほかの HTML は今までどおり文字）。画面 37 本。利用者が実機で確かめた。
- **画面をデザイナーの絵に合わせた**（spec 01 D21）: タイトルバーに検索と目（プレビュー）、道具の帯はアイコン＋文字（狭い窓では絵だけ）、
  テーマはライト｜ダークの 2 つ並び、文字サイズはスライダー、ライトは無彩の灰。画面 42 本。起動時間は足す前と交互 6 回で差が見分けられない。利用者が実機で見た。
- ルーラーの 120 桁の線が本文の外に出て横の送りが出ていたのを直した（spec 01 D14 の追記・failures #11）。画面 45 本。
- **矩形選択を秀丸に合わせた**（spec 01 D22。`app/src/editor/box.ts`）: 画面の x の長方形で全角が混ざってもそろう・Alt/Ctrl＋ドラッグ・Shift＋Alt＋矢印・
  打つと左の辺に入る（短い行は空白で埋める）・アプリの中の BOX コピーは BOX 貼り付け。画面 52 本。起動時間は差が見分けられない。利用者が実機で表の四角がそろうのを見た。
- **秀丸のキーマクロを足した**（spec 01 D23。`app/src/editor/macro.ts`）: Shift+F1 で記録の始め・終わり、Shift+F2 で再生、Ctrl+Shift+F2 で回数を聞いて繰り返す。
  取り消し 1 回で再生の全部が戻る。アプリのキー・マウス・検索欄の字は記録しない。状態欄の MCP の左にキーの案内（記録中は赤い「記録中」）。
  画面 63 本。起動時間は差が見分けられない。利用者が実機で確かめた（日本語・本物のクリップボード・繰り返しと取り消し）。
- **アーカイブ一覧の窓をデザイナーの絵に合わせた**（spec 02 D15）: 件数・言語の札（一覧にある言語だけ）・✕ Esc・フォルダを開く・キーの形の案内。画面 56 本。起動時間は差が見分けられない。
- **アプリのアイコンを利用者の絵にした**（spec 01 D24。元は `images/image.png`、`npx tauri icon` で作り直す）。実行ファイルは利用者が確かめた。タスクバーは控えの入れ替わり待ち。
- **設定画面・トレイ常駐・サインインで起動を足した**（spec 01 D25）: タイトルバーの目の右に ⚙。設定画面はエディタの所と入れ替わり（一般・フォント表示（D35 で「表示」から改名）・保持期間・言語・MCP）、右上の ← か Esc で戻る。
  ✕ は既定でトレイにしまう（選べる）。文字サイズは 4 段（px は設定で）。MCP の窓は設定画面へ移した（spec 03 D4）。Rust 56 本・画面 73 本。
  起動時間は差が見分けられない（トレイの絵は画面ができてから作る）。常駐は private 約 210 MB。トレイ常駐・✕ でしまう・サインインで起動は利用者が実機で確かめた（2026-12-14）。
- **全消去を外し、タブの右クリック／長押しにメニューを出した**（spec 01 D26）: 閉じる・他のタブを閉じる・右側を閉じる・すべて閉じる・アーカイブにしまう・閉じたタブを開き直す。
  まとめて閉じても確認せず、Ctrl+Shift+T 1 回でまとめて戻す。`delete_all_notes` は外した（data_contract v13）。ルーラーがメニューや一覧の窓の前に出ていたのを直した（failures #13 —
  `isolation` で閉じ込めると起動が約 +50 ms 遅くなったので、CodeMirror の欄の z-index を下げる形）。Rust 55 本・画面 85 本。起動時間は差が見分けられない。利用者が実機で確かめた（2026-12-13）。
- 窓は起動してすぐ出す（spec 01 D15）。
- **tailnet から MCP の口へ**（spec 03 D6）: `mcp.json` の `allowedHosts` に MagicDNS 名を書き、`tailscale serve` で中継する。利用者が tailnet の VM からつながるのを確かめた。
- **Mac の確認を GitHub Actions に載せた**（spec 01 D5、`.github/workflows/macos.yml`）: ランナー（Apple M1 仮想）で初回から型・画面 85 本・Rust 58 本・clippy・ビルドが通った。
  同じランナーで P0 の `blank` と交互に測ると、製品は `blank` より約 1.4 秒遅い。起動の各段に時刻を打つと（data_contract v16 の BenchHook.marks）、大半は
  画面から Rust を呼ぶ 2 回（`window_ready` 816 ms・`list_notes` 236 ms。Windows では 36・21 ms）。async にしても縮まなかった（「メインスレッドで待つ」の推定は外れ、同期に戻した — data_contract v18）。窓の写真で D19 の配置（左に赤・黄・緑）を見た。
  Mac の窓の設定に `create: false` が抜けていたのを直した（failures #14）。結果は spec 01「P1 の結果 — Mac」。
- **テーマの切り替えをタイトルバーの太陽と月のトグルにした**（spec 01 D27）: 目と ⚙ の間、今のテーマの絵（ダークは月）。道具の帯の「ライト｜ダーク」は外した。画面 86 本。起動時間は差が見分けられない。
- **文字サイズを「標準の px × 5 段の比率」にした**（spec 01 D28・data_contract v19）: 設定画面は標準の px 1 つ、帯は 極小・小・標準・大・特大（× 0.75・0.875・1・1.25・1.5）。画面 88 本。
- **プレビューの右上に大きさの帯**（spec 01 D29・data_contract v20）: 右の端にマウスが来ると「− 100% ＋ ↺」が浮かぶ。50〜200% の 10 刻み、100% は標準の px、Ctrl+ホイールでも。画面 92 本。
- **AI が足したタブへ切り替える**（spec 03 D7・data_contract v21）: 既定はタブだけ切り替える。設定画面の MCP の所で「切り替えない（今までの形）」「窓も前に出す」を選べる。メモもフォームも同じ。画面 95 本・Rust 59 本。
- **プレビューを GitHub の Markdown に寄せた**（spec 01 D30）: TODO を押すと本文の `[ ]` が入れ替わる・Mermaid・数式（KaTeX）・注意書き・脚注・コードの色分け・見出しの id・GitHub の見た目。
  Mermaid と KaTeX はその書き方があるときだけ読む。画面 111 本。実行ファイル 18.18 MB（+2.29 MB）。起動時間は見分けられない。
- **AI の grep・sed を足した**（spec 03 D8・D9・data_contract v22）: `grep_notes` はメモとアーカイブを正規表現で行ごとに探す。`replace_in_note` はメモ 1 枚の中を置き換える —
  D1 を改め、利用者のタブを書き換えてよい。ただし画面のエディタを通すので Ctrl+Z 1 回で戻る（利用者裁定）。Rust 62 本・画面 118 本。起動時間は見分けられない。実行ファイル 18.88 MB（+0.70 MB）。利用者が実機で確かめた。
  続きは spec 05（Python・Lean の実行と、AI からの実行は確認の窓で承認）。
- **Python・Lean の実行を足した**（spec 05 P2・data_contract v23）: 言語に Lean。Python・Lean のタブでアーカイブの左に ▶（実行中は ■ で止める）、出力は右のペイン（stderr は赤・終了コードと時間）。
  道は設定画面の「実行」（Rust の `run.json`。画面は道を渡さない）、Lake のプロジェクトを書けば `lake env lean`。Lean は `--json` で読み、誤りは赤・警告は琥珀色（D9）。Rust 76 本・画面 125 本。起動時間は見分けられない。実行ファイル 19.17 MB（+0.29 MB）。利用者が実機で確かめた。
- **AI から実行を頼めるようにした**（spec 05 P3・D7・D10・data_contract v25）: MCP の `run_note` で確認の窓（本文の全部）が出て、利用者が「実行」を押したときだけ、窓に出した本文が動く。結果は `get_run_result` でも取れる。道具は 11。Rust 80 本・画面 127 本。起動時間は見分けられない。実行ファイル 19.29 MB（+0.12 MB）。利用者が実機で確かめた（実行・断る）。
- **SQL の整形とエディタの右クリックのメニューを足した**（spec 01 D33・data_contract v30）: エディタを右クリックすると 切り取り・コピー・貼り付け・すべて選択、SQL のタブでは「SQL を整形」（`Shift+Alt+F` も）。
  PostgreSQL の書き方でキーワードと型は大文字、選んでいればその部分だけ、取り消し 1 回で戻る。部品は初めて整形したときに読む。画面 142 本。起動時間は見分けられない。実行ファイル 19.31 MB（+0.02 MB）。利用者が実機で確かめた（右クリック・ショートカットで整形、SQL 以外では出ない・効かない）。
- **英語の表示を足した**（spec 06・data_contract v31）: Lorekeel 式の手書きの `t('area.key', {name})`、辞書は `app/src/locales/{ja,en}.json`（252 鍵、鍵の網はテストで落とす）。エディタの検索の窓も CodeMirror の phrases で訳す（D8 — 利用者が実機で確かめた）。
  設定画面の「一般」に「表示の言語」（自動・日本語・English、すぐ効く）。Rust は `set_ui_language` で受け取り、トレイのメニュー・エラー文（`Text { ja, en }`）・無題の題を合わせる。
  MCP の案内・道具の説明・エラー文は英語だけ。画面 160 本・Rust 86 本。実行ファイル 19.31 MB（+8 KB）。起動時間は 足す前の版と順を入れ替えて 11 回ずつ測り +21.5・−87.5 ms で見分けられない（今日はこの機械が両方とも中央値 1.10〜1.24 秒と、前より遅い — 足す前の版も 1.1 秒を超えた）。トレイとエラー文が英語になるのは利用者が実機で確かめた。AI から見える説明が英語なのも新しいセッションで確かめた（P3、2026-12-15 — 漏れていた台帳の番号 2 か所を外し、テストで落とす）。v0.2.0 として配布の workflow に載せた。
- **プレビューをエディタの所まで広げるトグル**（spec 01 D34）: 大きさの帯の左端に `PanelLeftClose`（窓の最大化とは別の絵）。押すか Esc で戻る。覚えない。
  AI が足したタブへ切り替わっても広げたまま、TODO を押すのも AI の置き換えも効く（MCP で TODO を書き換えさせて進捗を見る使い方）。画面 163 本。
- **設定画面の「表示」を「フォント表示」（English は Fonts）に、書体の見本は枠なし・地は設定画面の色・文は表示の言語の辞書から**（spec 01 D35）。
  English の表示では見本に日本語の字を出さない。画面 165 本。D34・D35 とも利用者が実機で確かめた（2026-12-15）。
- プレビューの帯が浮かぶ右の端の幅を 56px から 96px に広げた（spec 01 D29 の追記 — 利用者「ホバー判定が小さい」）。
- **F5 で実行・Shift+F5 で止める**（spec 05 D11）: Python・Lean のタブで ▶・■ と同じ。連打・ほかの言語・設定画面・窓の間は起こさず、再読み込みは止めたまま。README のキーの表にも。画面 166 本。
- **タブを固定できるようにした**（spec 01 D36・data_contract v32）: タブのメニューの「固定する」で左端へ細く（📌 だけ、題は吹き出し、✕ なし — 利用者が実機で見て詰めた）。保持期間は変えない（利用者が選んだ）— 期限が来れば消える。
  まとめて閉じても残る。並びは Rust が守る（固定はいつも頭）。MCP の `list_notes` に `pinned`。Rust 90 本・画面 171 本。起動時間は見分けられない。実行ファイル 19.35 MB。
- **README・LICENSE（MIT）・Windows の CI・配布の workflow を足した**（spec 01 D31）: README は日本語だけ（2026-12-15 英語と日本語に分けた — spec 06 D9）、配布は署名なしで Release の下書きまで、winget は英語の UI ができるまで登録しない。
- **v0.3.1 を公開した**（2026-12-15、Latest）: v0.2.0 からの変更（固定・F5・プレビューを広げる・フォント表示）。リリースノートは Release の本文に日本語で。v0.3.0 はタグだけで配布していない（版の取り違え — failures #15）。
- **AI に読ませないタブを足した**（spec 03 D10・data_contract v33。利用者が実機で確かめた — MCP の一覧から消えた）: タブのメニューの「AI に読ませない」で印。印の付いたタブは MCP の道具 5 本から無いのと同じに見え（一覧・grep は除き、read・replace・run は無い id と同じ not_found）、
  アーカイブにしまえない（ファイルは印を持てないため）。Ctrl+Shift+T で印も戻る。止めるのは MCP だけ — メモのファイルは平文なので、ファイルを直接読む AI は読める（README に書いた）。
  Rust 95 本・画面 174 本。起動時間は固定の版と 4 組で見分けられない。実行ファイル 19.33 MB。
- **消える 15 分前にタブに火がつくようにした**（spec 01 D37・data_contract v34。利用者が実機で確かめた）: 題の左に動かない炎・地はうっすら橙・吹き出し「まもなく消えます」。
  火がついた瞬間に状態欄へ 1 回（起動時は出さない）。道具の帯の残り時間の赤も 15 分に。固定の細いタブは 📌 の代わりに炎。タイマーは次の「火がつく時刻」まで 1 つだけ。
  画面 179 本。起動時間は D10 の版と 4 組で見分けられない。
- **README を英語（`README.md`）と日本語（`README_ja.md`）に分けた**（spec 06 D9）。画面の名前は en.json にそろえた。残る未決は spec 06 U1（winget）。
- **winget の準備をした**（spec 06 D10）: MSI で出す（ID `Outcasts.Pugillares`）。Windows の配布物も NSIS をやめて MSI だけに（同じ端末に 2 つ入ると古い版が AI に読ませない印を消すため）。v0.4.0 は MSI で作り直して公開し、Sandbox で入れて消せるのを見てから `Outcasts.Pugillares` 0.4.0 を [microsoft/winget-pkgs#506657](https://github.com/microsoft/winget-pkgs/pull/506657) で提出（2026-12-15、マージ待ち。マージされたら README に winget を足す）。
- GitHub に公開して push 済み（main）。Mac で `window_ready`・`list_notes` が遅い理由は 2026-12-14 に調べて区切った（利用者「ここで区切る」）: 遅いのは Rust が返してから画面で続きが動くまでで、`opened` の後に約 0.9 秒の止まりが 1 回ある（`show()` でも最初の描画でもない。中身は未特定）。仮想の Mac の値なので、本物の Mac で遅いという声が出たら spec 01「P1 の結果 — Mac」の続きから再開する。

## コマンド

`app/` で:

- `npm install` — 初回
- `npm test` — 画面のテスト（vitest）。`npm run typecheck` — 型
- `cargo test` / `cargo clippy --all-targets` — `app/src-tauri/` で。Rust のテスト
- `npx tauri dev` — 開発用に起動（Vite は 1421 番）。**本物のメモ（identifier `jp.outcasts.pugillares`）を使う**
- `npx tauri build --no-bundle` — `app/src-tauri/target/release/pugillares.exe`
- 起動時間: `pwsh -File bench/app-startup/build.ps1` → `pwsh -File bench/app-startup/measure.ps1`
- Mac: `gh workflow run macos.yml`（`main` への push でも流れる）→ `gh run download <id> -n macos-startup`

Tauri の CLI は `npx tauri`（v2）を使う。グローバルの `cargo tauri` は v1 なので使わない。
