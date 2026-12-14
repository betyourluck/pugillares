# spec 05 — コードの実行（Python・Lean）

状態: **rev1（2026-12-13）**。D1〜D7 は利用者の求めと裁定から、D8 は Neo が決めた細部。P1（spec 03 D8・D9）着地 — 利用者が実機で確かめた。P2 着地 — 利用者が実機で確かめた。P3 着地 — 利用者が実機で確かめた。

## 目的

利用者の言葉: 「PythonとLeanを動かせるようにしたい。言語でPythonまたはLeanを選ぶと、実行ボタンがアーカイブの左に現れて
クリックすると表示されているコードを実行する。LeanやPythonのパスは設定画面に書いておく」。

書き捨てのメモで、ちょっとしたコードを試す。IDE にはしない（北極星: 機能を足すほど VS Code に近づく）。

## 決定

### D1 言語に Lean を足す
- `Language` に `lean` を足す（data_contract。アーカイブの拡張子は `.lean`）。色分けは CodeMirror の部品が無いので、キーワード・コメント・文字列だけの小さな StreamLanguage を書く（開いたときに読む）。

### D2 実行ボタンは道具の帯のアーカイブの左。Python と Lean のタブにだけ出る
- ▶ 実行。実行中は ■ 止める に変わる（利用者が選んだ: 「■ で止めるだけ」— 時間の上限は置かない）。
- 実行するのは、エディタに出ている本文の全部。stdin は空で渡す（input() は EOF になる）。
- 同時に動くのは 1 つ。フォームのタブには出さない。

### D3 出力は右のペイン（利用者が選んだ）
- プレビュー・フォームと同じ右側に「出力」を出す。標準出力・エラー（赤）・終了コード・かかった時間・止めたか。
- 出力はタブごとに覚える（保存しない — 閉じる・再起動で消える）。✕ で閉じる。出力がある間は、そのタブの右は出力（プレビューより先）。
- 出力は 1 MB で打ち切る（それ以上は捨てて「打ち切り」と出す）。

### D4 動かし方
- 本文を一時ファイルに書き（`{app_cache_dir}/run/{note_id}.py` / `.lean`）、そのファイルを渡す。作業フォルダは一時ファイルの所。
- Python: `{python} -X utf8 {file}`（Windows で出力の文字化けを避ける。`PYTHONIOENCODING=utf-8` も渡す）。
- Lean: `{lean} {file}`。設定で Lake のプロジェクトのフォルダを書いたら、そこを作業フォルダにして `{lake} env lean {file}`（Mathlib などが使える — 利用者が選んだ）。
- Windows では黒い窓を出さない（CREATE_NO_WINDOW）。止めるはプロセスを kill。
- 起こすのは Rust（`std::process`）。画面からは実行するものの道を渡さない（道は Rust の設定にだけある）。

### D5 道は設定画面に書く（Rust の `{app_data_dir}/run.json`）
- Python の道（既定 Windows `python`、Mac `python3`）・Lean の道（既定 `lean`）・Lake の道（既定 `lake`）・Lean のプロジェクトのフォルダ（既定 空）。
- 道が見つからないときは、出力に「{道} が見つかりません。設定画面の実行の所で道を書いてください」。
- 設定画面に「実行」の所を足す。「確かめる」ボタンで `--version` を流して版を出す。

### D6 起動の軽さ（spec 01 D9）
- 実行の画面部品（出力のペイン）は使うときに読む（lazy）。Rust の設定は読むときに読む（起動では読まない）。

### D7 AI から実行を頼める。利用者が確認の窓で承認したら動く（2026-12-13 利用者裁定）
利用者の言葉: 「AIからも呼べる。ただし確認ダイアログがでて承認すれば実行される」。
- ツール `run_note(id, wait_seconds?)`: 画面に確認の窓（タブの題・言語・本文・「実行」「断る」）を出す。承認すると D2〜D4 と同じに動き、出力は右のペインにも出る。
  返すのは `{ request_id, status: 'pending' | 'running' | 'done' | 'denied' | 'gone', stdout?, stderr?, exit_code?, duration_ms?, killed?, truncated?, error? }`
  （running は 2026-12-13 に足した — 承認待ちと実行中を AI が見分けられるように）。
  `wait_seconds`（既定 50、上限 240 — get_form_result と同じ）まで待ち、まだなら pending か running。続きは `get_run_result(request_id)`。
- 窓を出してもタブは切り替えない（窓だけが前に出る）。断る・閉じるは denied。

### D8 細部（2026-12-13 Neo が決めた — spec に無かったもの）
- 出力は届いた順に流す（`run_output`）。長い Lean の検査でも途中が見える。終わりは `run_finished`（終了コード・時間・止めたか・打ち切ったか）。
- 止めるは子のプロセスまで（`lake env lean` は lake が lean を起こすので、lake だけ止めると lean が残る）。Windows は `taskkill /T /F`、Mac はプロセスグループごと。
- 実行中のタブを閉じる・しまう・期限で消えると止める。ほかのタブが実行中なら ▶ は押せない（「ほかのタブで実行中」）。
- 出力のペインの ✕ で出力を捨て、右はプレビュー（開いていれば）に戻る。キーの割り当ては置かない（求められていない）。
- Lean を言語に足すと、今の利用者の「言語の一覧」（`pugi.languages`）には入っていない。`pugi.languages_known` を足し、後から足した言語は一覧に出す。
- Python には `PYTHONUNBUFFERED=1` も渡す（print が溜まらず流れる）。

### D9 Lean の誤りは赤く、一時ファイルの道は見せない（2026-12-13 利用者「直して」）
本物の lean で試すと、Lean は誤りも `#eval` の結果も標準出力に書き、誤りの頭は一時ファイルの長い道だった（`…\run\{id}.lean:8:22: error: …`）。
文字だけでは誤りの終わりが分からない（誤りの直後に次の `#eval` の結果が続く）。
- Lean は `--json` で起こす（`lake env lean --json` も）。1 行 1 通の JSON（severity・pos・data）を読み、
  information（`#eval` の結果など）は stdout、error は stderr（赤）、warning は新しい流れ `warning`（琥珀色）。誤りと警告は `行:桁: error: 本文` の形にする。JSON でない行はそのまま stdout。
- 出力の中の一時ファイルの道は「このタブ」に置き換える（Python の `File "このタブ", line 3`）。表示の言語が English なら「this tab」（spec 06 D4）。
- そのため出力は行ごとに流す（道や JSON が読みの切れ目で割れないように）。改行の無い長い行は 4 KB ずつ出す。

### D10 確認の窓の細部（2026-12-13 Neo が決めた — P3）
- 窓には本文の**全部**を出し（長ければ窓の中で送る）、承認したら**窓に出した本文そのもの**を実行する。窓を出した後に AI が `replace_in_note` で書き換えても、利用者が見ていないコードは走らない。
- 頼みは列に並べて 1 つずつ出す。頼みが来たら窓を前に出す（`raise_window`。タブは切り替えない）。Esc と外を押すのは「断る」。
- ほかのタブが実行中の間は「実行」を押せない（終われば押せる）。断るのはいつでもできる。
- 起こせなかった（道が見つからない等）ときは done で error に理由。タブが閉じられていたら gone。アプリを再起動すると頼みは消える（gone）。
- AI に返す出力は 1 MB まで（画面と同じ）。Lean の警告は stderr に入れる（`4:8: warning: …` の形なので見分けられる）。
- 頼みは終わってからも覚えておく（AI が後で get_run_result で取れるように）。最近の 32 件まで。
- 道具の注記: `run_note` は書き換えない・壊さないが、外のプロセスを起こす（open_world）。`get_run_result` は読むだけ。

## Phase
- **P1**: spec 03 D8・D9（AI の grep・sed）。結果は spec 03「D8・D9 の結果」。
- **P2**: D1〜D6（Lean・実行ボタン・出力のペイン・設定）。
- **P3**: D7（AI から実行・確認の窓）。

## P2 の結果（2026-12-13）
- 着地（Rust）: `src/run.rs`（`RunSettings` の読み書き・`plan`・`write_source`・`Runner` — 起こす・流す・止める・同時に 1 つ・1 MB で打ち切り・`version_of`）。
  `lib.rs` に command 5 本（`run_code`・`stop_run`・`run_settings`・`set_run_settings`・`check_runtime`）とイベント `run_output`・`run_finished`。`Language::Lean`・拡張子 `.lean`。
- 着地（画面）: `editor/lean.ts`（StreamLanguage の小さな色分け — キーワード・入れ子の注釈・文字列・数・`#eval` など。lazy）、`ui/RunPane.tsx`（出力のペイン。lazy）、
  `ui/RunSettings.tsx`（設定画面の「実行」）、`App.tsx` の ▶ / ■ と出力のタブごとの持ち方、`prefs.ts` の `pugi.languages_known`。
- テスト: Rust 72 本（Python を本物で起こす — 日本語・stderr・終了コード、止める・同時に 1 つ、1 MB で打ち切っても子は詰まらない、道が無い、`--version`、
  設定の既定・壊れた設定を上書きしない・空は既定、起こし方 3 通り、`.lean`）。画面 124 本（▶ の場所、流れる出力と ■、終わりの文、✕、起こせない理由、閉じると止める、
  ほかのタブは押せない、設定の「実行」、Lean の色分け、後から足した言語が一覧に出る）。どれも先に赤を見た。
- 起動時間: 足す前（D7 の時の exe — D30・D8・D9 も含む差）と 3 組で −364（揺れ）・+92.5・+37.5 ms。画面の JS の段（app_effect → ready）は同じで、差はページを開く前。見分けられない。
- 実行ファイル: 18.88 → 19.17 MB（+0.29 MB）。
- この機械の `lean` は elan の既定のツールチェーンが無く動かない（`elan default stable` が要る — 大きなダウンロードなので利用者に任せた）。その時は出力のペインに lean のエラーが赤で出て終了コード 1、
  「確かめる」も同じ理由を出す。
- 利用者の求めで Lean のツールチェーン（4.36.0）を入れた（`elan default stable`）。シェルを通さず起こしても動いた（`WinGet\Links` は登録簿の利用者の PATH にあり、Explorer から起こしたアプリにも渡る。既定のツールチェーンは `~/.elan` にある）。
- D9 を足した: Lean は `--json` で読み、誤りは赤・警告は琥珀色・`行:桁: error:`、Python の道は「このタブ」。テストを先に赤（Rust 5 本・画面 1 本）。本物の lean で起こすテストも足した（lean が無い所では飛ばす）。
  Rust 76 本・画面 125 本・clippy 0。起動の道筋には触れないので起動時間は測っていない。
- 利用者が実機で確かめた（2026-12-13「見たのでコミット」）。

## P3 の結果（2026-12-13）
- 着地（Rust）: `mcp/mod.rs` に `RunRequests`（頼みの状態。承認待ち → 実行中 → 終わり・断った・gone。出力は 1 MB まで、最近の 32 件）と `RunRequested`。
  `tools.rs` に `run_note`・`get_run_result`（道具は 11）。`lib.rs` の `run_code` に `request_id?`（承認待ちでなければ断る。起こせなければその頼みを done・error に）、
  command `deny_run_request`、イベント `run_requested`（送ったら窓を前に出す）。
- 着地（画面）: `ui/RunApproval.tsx`（確認の窓 — 題・言語・本文の全部・「断る」「実行」。既定のフォーカスは「断る」）。`App.tsx` は頼みを列に並べ、頭を窓に出すときに本文を写し、
  承認したらその本文を起こす。窓に出す前にタブが無ければ gone、閉じたタブへの頼みも gone。
- テスト: Rust 80 本（+4 — 承認して出力を返す・断る / pending → running → done と get_run_result / フォーム・ほかの言語・無い id を断る / 1 MB・失敗・gone・32 件）。
  画面 127 本（+2、先に赤を見た）。clippy 0。Rust のテストは先に書いたが、赤を走らせて見るのは飛ばした。
- 起動時間: P2 の版と交互に 3 組、差は +17・+230.5・+27.5 ms（2 組目は足した版が 1164 ms。順を入れ替えた 3 組目は before も 1116 ms で、機械が全体に重い時間帯）。
  画面の段（app_effect → ready）は 204 と P2 の版の 208.5 ms で同じ。差は窓を作る段（Tauri・WebView2）に出ていて、この変更は触れていない。実行ファイル 19.29 MB（+0.12 MB）。
- 利用者が実機で確かめた（2026-12-13）: Neo が run_note で Lean のメモを頼み、利用者が「実行」— 出力・誤り（stderr）・終了コード 1 が AI に返った（初回 25 秒、以後約 0.9 秒）。
  「断る」で denied、get_run_result でも denied。途中の文がツールの待ちの間は利用者に届かず、断ってほしい頼みで「実行」が押された — 頼みの前にターンを切って伝えた。
