# spec 03 — MCP サーバ: AI からメモを読み書きする（rev3, 2026-12-13 — D8・D9 を足した）

状態: **P1〜P3 着地（2026-12-10）**。残りは `read_archive` の成功の場合を実機で（下の「P3 の結果」）。rev1 = 動きの流れを利用者が案 A に決めた（D1）。rev2 = 細部 U2〜U5 も案 A に決めた（D2〜D5、利用者裁定「案のとおりで」）。
先に「AI が何をすると、画面がどう動くか」を決め、細部を後にした（spec 02 で、規則から組み立てた案が利用者の像とずれた反省 — spec 02 D8）。
名詞と型の正本は `data_contract.yaml`（spec 03 の名詞は U が決まってから足す）。この spec は「なぜそうするか」と Phase を持つ。

## 目的

CLAUDE.md の 3 つの追加の 2 つ目。AI（Claude Code など）が MCP のツールで pugillares のメモを読み書きできるようにする。
spec 04（JSON Schema からフォーム）もこの口の上に載る（spec 01 案 A4: 「出す」ツールと「結果を取る」ツール）。

## 接地（何に基づいて決めるか）

| 資料 | 場所 | 読んだこと |
|---|---|---|
| spec 01 の案 | `specs/01_volatile_editor_core.md` A2・A3・新しく足すもの | メモを Rust 側に置いたのは MCP から見えるようにするため（D13）。案 A3「GUI の中で HTTP を待ち受ける（127.0.0.1 だけ・トークン・Host と Origin を確かめる）」。1 つだけ起動するのは、2 つ目が MCP の口を別に持たないため |
| Lorelei spec 03 | `Lorelei/specs/03_http-mcp-in-gui.md`（Done） | rmcp の Streamable HTTP を axum 0.8 に載せ、GUI の中で `127.0.0.1:{port}/mcp`（既定 39642）。`Authorization: Bearer` を定数時間で比べる・Host は rmcp の既定（loopback）・Origin は loopback だけで Origin の無い要求は通す。設定は `{app_data_dir}/mcp_server.json`（読めなければ待ち受けず書き込みも拒む）。トークンは初めて待ち受ける時に 1 回だけ作る。ポートが使われていても GUI は起動し、失敗を見せる。設定画面に登録コマンド（`claude mcp add --transport http …`）を出す。止めるのは合図だけでなく、ポートが空くまで待つ（P2 で踏んだ）。Claude Code の登録はフォルダごと（どこでも使うなら `--scope user`） |
| Fuseforks | Lorelei spec 03 の「現況 1」 | 既定のポート 39641。設定ファイルが読めないとき既定値で書き戻すと手で直した鍵を消す（Fuseforks failures #70） |
| NIK spec 03 | `NIK/specs/03_mcp.md`・`NIK/crates/nik_mcp/Cargo.toml` | rmcp **3.6**（`server`・`macros`・`transport-streamable-http-server`）を **hyper 1 の http1** に載せる（axum は使わない — hyper・tower は Tauri の依存で既にある。pugillares の Cargo.lock にも hyper・hyper-util・tower がある）。MCP の部分は Tauri に依存しない crate に分けた。検査の順は path 404 → トークン 401 → Host 403 → Origin 403 → 本体の大きさ 413（64 KiB）。トークンは別ファイルに置き、ログ・エラー・画面に出さない（コピーだけ）。ポートが使えないとき別のポートを選ばない（クライアントに登録した URL が無効になる）。使用中と、Windows の予約範囲（PermissionDenied）は別の文で知らせる。ツールの失敗は JSON-RPC のエラーでなく `isError: true` の結果で返す（AI が読んで直せる）。プロトコル 2026-07-28 では rmcp が要求ごとに処理役を作り直すので、状態は外の `Arc` に置く。Claude Code の `/mcp` は OAuth の発見を試みるが、404 を返せば Bearer のヘッダで使える。終わるときは MCP を先に、待たずに閉じる |
| NIK failures | `NIK/failures.md` #19・#16 | #19: コピーした `claude mcp add …` の 1 行を `~/.claude.json` に貼ると、JSON が壊れ、Claude Code が設定を作り直して MCP の設定が全部消えた → コピーする文に「ターミナルで実行する」と書く。#16: 煙のテストが利用者の設定（MCP を入れていた）を切った → 切り替える前に今の状態を読む |
| Claude Code の限り | NIK spec 03（調べた値） | ツールの出力は 1 万トークンで警告・2.5 万で打ち切り。HTTP のツールの待ちは 5 分。最初の接続は 3 回、切れたら 5 回まで試し直す。GUI を起動し直すと次の呼び出しでつなぎ直す |
| 製品のメモの置き場 | `app/src-tauri/src/store.rs`・`lib.rs` | メモは `NoteStore`（Mutex）が持ち、画面はコマンドで読み書きする。期限切れを決めるのは Rust だけで、消したら `notes_expired` を画面へ出す。本文は打鍵が止まって 300 ms 後に Rust へ届く |

## 決定

### D1 動きの流れ: AI は「読む」と「新しいタブに書く」。利用者が書いているタブは書き換えない（利用者裁定 2026-12-10「案 A で」）

> 2026-12-13 D9 で改めた: 置き換え（`replace_in_note`）だけは利用者のタブを書き換える。画面のエディタを通すので取り消しで戻り、打っている文字と食い違わない。

AI がつながっている間に起きることを、利用者から見た動きで書く。

1. 利用者が pugillares を起動している間だけ、AI から使える（閉じていれば Claude Code は「つながらない」と出す）。
2. **AI がメモを読む**: 「pugillares の 2 番目のタブを読んで」→ AI がタブの一覧と本文を読む。画面は何も変わらない。
   読めるのは期限内のメモだけ。打鍵してから 300 ms 以内の文字はまだ届いていないことがある。
3. **AI が新しいタブに書く**: 「結果を pugillares に出して」→ 末尾に期限付きのタブが 1 枚増える（保持期間は AI が選べる。既定 24 時間）。
   **利用者が書いているタブからは切り替えない・窓も前に出さない**。増えたタブには少しの間、印が付き、状態欄に「AI がメモを作りました」と出る。
   （2026-12-13 D7 で、既定は AI のタブへ切り替える形に替えた。この形は設定で選べる）
4. AI が書いたタブも、利用者のタブと同じく期限が来たら消え、Ctrl+S でアーカイブにしまえる。
5. **アーカイブ**: AI はアーカイブの一覧と中身を読める（「前にしまったメモを探して」）。戻す・消すは利用者が画面で行う。

- 理由: 利用者が打っているタブを AI が同時に書き換えると、打った文字と AI の文字が食い違い、元に戻す履歴も壊れる。
  新しいタブに出せば、使うかどうか・アーカイブするかを利用者が決められる。「要らないものは勝手に消える」ので、AI の出力が溜まっても期限で片付く。
- 採らなかった案: B（既存のタブへの追記・置換も — 画面のエディタへ外から書き込む仕組みが要る）、
  C（閉じる・アーカイブする・戻すも — 利用者の知らないうちにタブが消えうる）。

### D1 から出るツール（形の正本は data_contract `McpTools`）

| ツール | 中身 | 画面 |
|---|---|---|
| `list_notes` | 期限内のメモをタブの順に。id・タイトル・言語・作成時刻・期限・文字数（本文は載せない — 出力の上限 2.5 万トークン） | 変わらない |
| `read_note(id)` | 本文と上の項目。期限切れ・無い id は `isError`（「`list_notes` で今の一覧を見てください」） | 変わらない |
| `create_note(content, language?, duration?)` | 末尾にタブを足す。duration は 1h / 6h / 12h / 24h / 3d / 7d のどれか（既定 24h）。空の本文は断る。返すのは id・タイトル・期限 | タブが増える。切り替えない・窓を前に出さない。印と状態欄の知らせ |
| `list_archives(query?)` | アーカイブの一覧（名前・タイトル・言語・日時・大きさ）。query はタイトルの部分一致 | 変わらない |
| `read_archive(name)` | アーカイブの本文（spec 02 の戻すときと同じ検査 — フォルダの外・知らない拡張子・5 MB 超は断る） | 変わらない |

- 新しいタブの印: 利用者がそのタブを開くまで、タブの頭に小さな点を付ける（開いたら消える。保存しない — 起動し直したら消える）。
- 本文の大きさ: `create_note` の本文は 1 MB まで（HTTP の本体の上限もそれに合わせる。NIK の 64 KiB はメモには小さい）。

### D2 GUI の中で HTTP（MCP の Streamable HTTP）を `127.0.0.1` だけで待ち受ける（spec 01 案 A3。Lorelei と同じ作り）

  - 理由: メモは GUI のプロセスの `NoteStore` にあり、AI が作ったタブを画面へすぐ出すにも同じプロセスが近い。Lorelei で動いていて、罠も記録がある。
  - 代わりに負うもの: pugillares を閉じていると AI から使えない。待ち受けの口ができるので、トークン・Host・Origin の 3 つを確かめる。
  - 作りは NIK に倣う: rmcp 3.6 を hyper 1 に載せる（axum を足さない — hyper は既に Cargo.lock にある）。MCP の部分は Tauri に依存しない
    モジュールに分け、HTTP で initialize → tools/list → tools/call を通すテストを書く。ツールの失敗は `isError` の結果で返す。
- 採らなかった案: Claude Code が起動する別のプロセス（stdio）がメモのファイルを直接読み書きする。GUI を閉じていても使えるが、
  2 つのプロセスが同じメモを書くことになり、spec 01 で「1 つだけ起動する」とした理由（後に書いた方で前の入力が消える）とぶつかる。
- Origin は NIK と同じく「付いていれば断る」にした（Lorelei は loopback の Origin を通す）。pugillares の口をブラウザから呼ぶ使い道が無いため。

### D3 既定で待ち受ける。ポートは 39643

Fuseforks 39641・Lorelei 39642 と並べて使えるように。設定で切れる・変えられる。
ポートが使われていても pugillares は普通に起動し、待ち受けの失敗だけを見せる。設定（`mcp.json`）と鍵（`mcp_token`）は別のファイル（NIK と同じ。設定を人に見せても鍵が漏れない）。

### D4 状態欄の右に小さな「● MCP」の印。押すと設定の窓が開く

  窓には 有効 / ポート / トークン（伏せ字・コピー・作り直し）/ 待ち受けの状態 / 登録コマンド（コピーできる形）を置く（Lorelei D4 と同じ項目）。
  登録コマンド: `claude mcp add --scope user --transport http pugillares http://127.0.0.1:39643/mcp --header "Authorization: Bearer <トークン>"`（data_contract `McpServer.connect_line`）
  （どのフォルダの Claude Code からも使えるように user スコープを推す — Lorelei P0 で、local スコープはフォルダごとと分かった）。
  コピーのボタンの横に「ターミナルで実行してください（設定ファイルに貼らない）」と書く（NIK failures #19）。トークンは画面に出さずコピーだけ。
- 採らなかった案: 道具の帯に歯車を足す（道具の帯はもう 9 つあり、毎日は触らないものなので状態欄に寄せた）。
- （2026-12-12 変更 — spec 01 D25）設定の窓はなくし、同じ項目を設定画面の「MCP」に移した。「● MCP」は設定画面の MCP の所を開く。

### D5 起動の軽さ（spec 01 D9）

- 待ち受けは窓を出した後に始め、起動の道筋（入力できるまで）には載せない。足した後に、足す前の版と交互に測る（failures #5）。
- 実行ファイルは大きくなる（rmcp・hyper のサーバ部分）。測った値は「P1・P2 の結果」。

### D6 Host の検査に足す名前を設定で持つ（2026-12-13 利用者裁定「その形で直して」）

- 起点: 利用者が別の端末（tailnet の VM）から `tailscale serve` 経由で口を叩きたい。`tailscale serve --bg http://127.0.0.1:39643` で
  tailnet 限定の HTTPS を立てると、認証なしの `initialize` は 401（鍵の検査）、**鍵を付けると 403 `Host header is not allowed`** だった
  （VM の側で確かめた）。`tailscale serve` は Host を MagicDNS 名（`<端末>.<tailnet>.ts.net`）のまま渡すため
- 決定: `mcp.json` に `allowedHosts`（文字列の列・既定は空）を足し、rmcp の既定の loopback 3 つに付け足す。**bind は 127.0.0.1 のまま**
  （LAN には開かない）、鍵と Origin の検査も変えない。値は名前（英数字・ハイフン・ドット）と任意の `:ポート` だけを受け、ワイルドカードは受けない
  （`*.ts.net` を許すと tailnet の外の名前まで通る形を作りうる）。空なら書き戻さない（使わない人の `mcp.json` の形を変えない）
- 名前をソースに書かない: このリポジトリは公開で、MagicDNS 名には tailnet 名と端末名が入る。設定は `{app_data_dir}` にだけある
- 画面は作らない（手で書き、ポートの切り替えか再起動で効く）。使う人が出てから考える
- 実機: 2026-12-13 に tailnet の VM から MagicDNS 名（`tailscale serve` 経由・鍵つき）でつながった（利用者が確かめた）
- 代わりに負うもの: この版より前の pugillares は `allowedHosts` を書いた `mcp.json` を「形が違う」として読まず、待ち受けない（`deny_unknown_fields`）
- 採らなかった案: (a) Host を書き換える中継（Caddy の `header_up Host`）を間に挟む — コードは変えずに済むが、常駐するものが 1 つ増える
  (b) Host の検査を外す（`disable_allowed_hosts`）— DNS rebinding の守りを捨てる

### D7 AI が足したタブへ切り替えるかを設定で選ぶ。既定は切り替える（2026-12-13 利用者の求め・裁定）

利用者の言葉: 「MCPでエージェントに書かせたときに、そのタブがアクティブタブになったほうがいいかな。だけど設定でチェックで現行の形とアクティブタブにする形で選択できたほうがいいね。
書きながら裏でLLMに書かせたいって人もいるだろうし」。

- 設定画面の MCP の所にチェックを 2 つ置く（画面の好み — `localStorage`、data_contract v21）。
  - **「AI が作ったタブに切り替える」**（`pugi.ai_switch_tab`、既定 オン）。オンなら `note_added` を受けたときそのタブを開く。オフなら D1 の元の形（切り替えず、印と状態欄の知らせ）。
  - **「窓も前に出す」**（`pugi.ai_raise_window`、既定 オフ）。オンなら切り替えるときに窓を出して前面にする（トレイにしまっていても出す — `raise_window`）。
    切り替えがオフのときは効かない（欄は押せなくする）。利用者の言葉: 「これも設定できたほうがいいね。ただデフォルトはタブだけ切り替えるのがいい」。
- メモ（`create_note`）もフォーム（`ask_form`）も同じ設定に従う（利用者が選んだ）。状態欄の知らせはどちらの形でも出す。
- 切り替えても設定画面は閉じない（AI が書くたびに設定の途中から追い出さない）。エディタの所に戻ると AI のタブが開いている。
- 「既定に戻す」では戻さない（MCP の設定と同じく、別に決めるもの）。
- 窓を前に出さない既定にした理由: Claude Code などを打っている手元の入力を奪わない。次に窓を見たときに AI のタブが開いている。
- 注意: 切り替えがオンで、利用者が pugillares で打っている最中に AI が書くと、打った文字は AI のタブに入る。書きながら裏で書かせる人はオフにする（利用者の言葉のとおり）。
- 実装（2026-12-13）: `lib/prefs.ts`（`aiSwitchTab`・`aiRaiseWindow`）・`App.tsx`（`note_added` で設定を見て `host.open` — 設定画面は閉じない）・
  `ui/SettingsPage.tsx`（MCP の所の 2 つのチェック）・`tray.rs`（`raise_window` = トレイの「開く」と同じ `show_main`）。
  テストは先に赤を見た（6 本 — 既定・読み書き・既定に戻す・既定で切り替える・窓を前に出す・設定画面の欄）。元の形のテスト 2 本（メモ・フォーム）は切り替えない設定で残した。
  画面 95 本・Rust 59 本・clippy。起動時間は D29 の版と順を入れ替えて 4 組、差は +9.5・−42.5・−9.5・+157.5 ms（最後の組は足した版の 1 回が 1762 ms に飛び、差はページを開く前に出ている。
  画面の JS の段は +9・+4 ms）。`bench/app-startup/results/20261213-d7-*`。計測用の版で設定画面を撮ろうとしたが、窓が前面に出ずクリックが届かなかったので撮っていない。
- 利用者が実機で見た（「見たのでコミット」、2026-12-13）。

### D8 AI の grep: メモとアーカイブを正規表現で探す（2026-12-13 利用者の求め・裁定）

利用者の言葉: 「grepやsedのようなコマンドが欲しい」「grepやsedは人間ユーザーは使わない、MCPからAIにそれを使わせたい」。
探す所は「メモとアーカイブ」（利用者が選んだ）。

- ツール `grep_notes(pattern, ignore_case?, invert?, scope?, ids?, names?, max_results?)`。読むだけ（read_only）。
  - `scope`: `notes`（期限内のメモ）・`archives`（アーカイブのファイル）・`all`（既定）。`ids`・`names` で探す所を絞れる。
  - 返すのは当たった行: `{ source: 'note' | 'archive', id or name, title, line (1 から), text }`。1 行は 500 字で切る。
    `max_results`（既定 200、上限 2000）で打ち切ったら `truncated: true`。
  - 正規表現は Rust の `regex`（後ろ読み・後方参照なし。行ごとに当てる）。不正な式は invalid_argument。
  - メモは read_note と同じく保存済みの本文を読む（打って 300 ms 以内の文字はまだ無いことがある）。アーカイブで UTF-8 でないファイルは飛ばす。
- 外の grep は呼ばない（Windows と Mac で同じ動きにするため・プロセスを起こさないため）。

### D9 AI の sed: メモ 1 枚の中を置き換える。利用者のタブを書き換えてよい（2026-12-13 利用者裁定 — D1 を改める）

利用者が選んだ: 「書き換えてよい。取り消しで戻る」。

- ツール `replace_in_note(id, pattern, replacement, flags?)`。`flags` は `g`（全部。既定）・`i`（大小を区別しない）・`m`（^ $ を行ごと）の組。
  正規表現と置き換えの書き方は JavaScript（`$1`・`$<名前>`・`$&`）。返すのは置き換えた数と新しいタイトル。0 件なら書き換えない。
- 置き換えは **画面のエディタを通して** 入れる（Rust は本文を直接書かない）。画面がそのメモの今の本文（打ちかけを含む）に当て、1 つの取り消しのまとまりにする。
  Ctrl+Z 1 回で戻る。打っている文字と食い違わない。保存はふつうの打鍵と同じ道。
  - Rust → 画面: イベント `replace_requested { request_id, id, pattern, replacement, flags }`。画面 → Rust: コマンド `answer_replace(request_id, result)`。
    Rust は 10 秒待って答えが無ければ unavailable（画面が無い）を返す。
- 断るもの: フォームのタブ（読むだけ）・期限切れ・無い id・不正な式・置き換えた後が 1 MB を超えるもの。
- タブは切り替えない（D7 の設定に関わらず — 書き換えは今あるタブなので）。状態欄に「AI が置き換えました: {タイトル}（n 件）」。開いていないタブなら印を付ける。
- D1 の「利用者が書いているタブは書き換えない」はこの道だけ改める（本文を丸ごと書く道は今も無い）。理由: 取り消しで戻れ、打っている文字と食い違わないので、D1 が避けたかった害が出ない。

#### D8・D9 の結果（2026-12-13）
- 着地（Rust）: `tools.rs` に `grep_notes`・`replace_in_note`（道具は 9 本）。`mod.rs` に `Screen`（道具から画面への道 — `note_added` と `replace_requested` の知らせ先と、答えを待つ `Asks`）。
  `lib.rs` に command `answer_replace` とイベント `replace_requested`。`ErrorCode` に `unavailable`。正規表現は `regex` クレート（tauri のビルド時の依存として Cargo.lock に既にあった）。
- 着地（画面）: `editor/replace.ts`（`regexReplace` — 数を数え、前後の同じ所を除いた 1 つの change を作る）、`EditorHost.replaceIn`（開いているタブは dispatch、
  開いていないタブは取っておいた状態に足して保存を予約。`isolateHistory` で 1 つの取り消し）。`App.tsx` が `replace_requested` を受けて答え、開いていないタブには印。
- テスト: Rust 62 本（grep の当たり・絞り・invert・打ち切り・不正な式 / 置き換えは画面に頼んで答えを返す・Rust は本文を書かない / フォーム・flags・無い id・画面が答えない）。
  画面 118 本（`regexReplace` 5 本、App 2 本 — 開いているタブは取り消し 1 回で戻る・開いていないタブにも入り開いて戻る・不正な式と無い id は error で答える）。
- 起動時間: 足す前と 11 回ずつ 3 組で −3.5・+123・−63.5 ms（2 番目に測った方が速く出る順の偏り）。画面の JS の段は同じ。見分けられない。
- 実行ファイル: 18.18 → 18.88 MB（+0.70 MB — `regex` が実行ファイルに入った）。
- 利用者が実機で確かめた（2026-12-13「見たのでコミット」）。

## Phase

- **P0（省いた）**: 「GUI の中の Streamable HTTP に Claude Code からつながるか」は Lorelei P0 と NIK で確かめ済み。残る未知（起動時間と実行ファイルの大きさ）は P1 の後に測る。
- **P1**: D1 のツール 5 本、トークン・Host・Origin の検査、AI が作ったタブを画面へ届けるイベントと印。
- **P2**: 設定（`mcp.json`・`mcp_token`）・状態欄の印・設定の窓・登録コマンド。
- **P3**: 実機 — 利用者が登録コマンドで Claude Code に登録し、読む・書く・アーカイブを読むを呼ぶ。AI が足したタブが、切り替わらずに印付きで増えることを見る。

## P1・P2 の結果（2026-12-10。まとめて実装した）

- 着地（Rust）: `src/mcp/`（`server.rs` = 口と守り・`tools.rs` = 道具 5 本・`token.rs` = 鍵・`host.rs` = 設定に合わせて開け閉めする `McpHost`）、
  `src/notes.rs`（`Notes` — 画面のコマンドと MCP が分け合う置き場。もとは `AppState` が直に持っていた）。`NoteStore` に `create_with_content`・`get`、
  `store::read_archive`（戻すときの読み方を MCP の `read_archive` と分け合う）。command 5 本（`mcp_status` / `set_mcp_enabled` / `set_mcp_port` /
  `regenerate_mcp_token` / `mcp_connect_line`）とイベント `note_added`・`mcp_status`。待ち受けは `setup` から非同期に開く。
- 着地（画面）: `ui/McpSettings.tsx`（lazy）、状態欄の「● MCP」（待ち受け中は青・失敗は赤）、`TabBar` の印（AI が足して、まだ開いていないタブの頭の点）。
  `note_added` を受けるとタブを末尾に足し、切り替えず、状態欄に「AI がメモを作りました: {タイトル}」。窓（一覧・MCP の設定）を開いている間は Ctrl のキーを裏へ通さない。
- data_contract v9 を先に凍結した（`McpServer` / `McpSettings` / `McpStatus` / `McpTools`、commands と events）。
- Neo が決めた細部（spec の D に無かったもの）: 鍵は 16 進 64 字（base64 の crate を足さない）/ 鍵のファイルが壊れていたら作り直す（NIK と同じ）、
  設定のファイルが壊れていたら待ち受けず上書きもしない（Lorelei と同じ）/ 本体の上限 4 MiB（本文 1 MB を JSON に逃がしても収まる）/
  `create_note` の言語の既定は markdown（data_contract `Language.default`）/ 道具の失敗の文に「list_notes / list_archives で今の一覧を見てください」を足す。
- テスト: Rust 45 本（MCP 13 本 — 守り 404/401/403/403/413・道具 5 本と注記・作る / 断る / 利用者のメモに触らない・アーカイブは読むだけ・
  2026-07-28 の要求・既定で待ち受け鍵は 1 回だけ作る・切る / 作り直すと前の鍵は 401・同じポートで開き直す・使用中のポート・壊れた設定）。画面 20 本（足したもの 2 本）。clippy 警告 0。
- 壊して確かめた: 鍵の検査・Origin の検査・`note_added` の知らせ・壊れた設定を上書きしない（Rust）、印が消えない・AI のタブへ切り替える・
  同じ知らせで 2 枚・設定の窓の裏へ Ctrl+S が通る（画面）。どれも該当のテストが落ちた。**「閉じ終わるのを待つ」（`McpServer::shutdown` の待ち）を外しても
  テストは落ちなかった** — この機械では、設定と鍵を読み直す間に受付のタスクが終わり、同じポートを取り直せてしまう。Lorelei P2 で踏んだ競合なので待ちは残した。
  画面のテストの 1 本は、Ctrl+S の直後に「呼ばれていない」を見ていて壊しても緑だった（アーカイブは保存を待ってから呼ぶ）。確かめる位置を待ちの後へ移した（failures #6）。
- 実物の exe（計測用の identifier）に HTTP で: 鍵なし 401・initialize 200・`create_note` でメモのファイルが増え `list_notes` に並んだ。画面の見た目（印・知らせ）は P3 で利用者が見る。
- **実行ファイル: 10.16 MB → 15.25 MB（+5.09 MB）**。P0 の Monaco（+2.76 MB）より大きい。中身の内訳（rmcp・schemars・hyper のサーバ）は測っていない。
  release の設定（LTO・opt-level）は触っていない。
- **起動時間（入力できるまで、温まった起動の中央値、11 回ずつ）**: 足す前の版と交互に 3 回 — 足す前 1268 / 1027 / 1018 ms、足した後 938 / 975 / 971 ms。
  差は見分けられない（1 回目の足す前の値はビルド直後のゆれ — failures #5）。D9 の目安 1.1 秒の内。結果は `bench/app-startup/results/20261210-1731`〜`1733`。

## P3 の結果（2026-12-10）

利用者が `npx tauri dev` を起動し、設定の窓の登録コマンドで Claude Code に登録した。Neo のセッションに `pugillares` の 5 本と instructions が届いた。

| 呼んだもの | 結果 |
|---|---|
| `list_notes` | 開いていた 1 枚（無題のメモ、0 字）が返った |
| `read_note`（その id） | 本文 `""` と期限が返った |
| `list_archives` | `{"archives":[]}`（アーカイブはまだ無い） |
| `read_archive("../notes/x.md")` | `isError` で `invalid_argument: アーカイブとして読めないファイル名です` |
| `create_note`（Markdown・1h） | `title`「P3 の確認（Neo から）」・期限が返り、`list_notes` の末尾に 169 字で並んだ |
| `create_note`（空白だけ） | `isError` で `invalid_argument: 本文が空のメモは作りません` |

- **利用者が画面で確かめた**（「見えた」）: 開いていたタブから切り替わらない・末尾のタブの頭に点が付き開くと消える・状態欄に「AI がメモを作りました: …」。
- `read_archive` の成功の場合も、spec 02 の実機の確認のときに確かめた（2026-12-10 — 利用者がしまった `.md` と、完了したフォームの答えの `.json` を読めた）。

## スコープ外

- LAN・遠隔からの接続、TLS（tailnet からは D6 の `allowedHosts` と `tailscale serve` で届く。TLS は `tailscale serve` が持つ）
- JSON Schema からのフォーム（spec 04）
