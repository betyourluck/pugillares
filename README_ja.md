# Outcasts Pugillares

[English](README.md) | 日本語

**消える書き捨てエディタ** — 時間が来るとタブごと消える、編集用のスクラッチパッドです。

ちょっと貼って直して、どこかへ持っていく。その途中の文字の置き場です。メモ帳の置き換えではありません。
要らないものは期限が来たら勝手に消え、残したいものだけをファイルにしまいます。
AI（MCP）からも読み書きでき、AI が渡した JSON Schema は入力フォームになります。

名前は古代ローマの蝋板（pugillares — 書いては平らに均して消す手帳）から。

## できること

- **消えるタブ** — タブ 1 枚がメモ 1 枚。作成から保持期間（1 時間・6 時間・12 時間・24 時間・3 日・7 日）が過ぎると消えます。
  打つ手が止まると 0.3 秒で保存され、落ちても次の起動で戻ります。閉じたタブは Ctrl+Shift+T で開き直せます。
  しばらく手元に置きたいタブは固定すると、細くなって左端にまとまります（固定しても期限が来れば消えます）。
  消える 15 分前になるとタブに火がつき、状態欄で知らせます（保持期間を延ばすと火は消えます）。
- **アーカイブ** — 残したいタブは Ctrl+S でファイルにしまいます（`ドキュメント\pugillares\{作成日時}_{タイトル}.{拡張子}`）。
  Ctrl+O の一覧から戻すと、また期限付きのタブになります。
- **エディタ** — CodeMirror 6。言語ごとの色分け、検索と置換、ルーラー。秀丸に合わせた矩形選択（全角が混ざってもそろう）とキー操作の記録・再生。SQL の整形（PostgreSQL の書き方、キーワードは大文字）。
- **プレビュー** — Markdown を GitHub に寄せて描きます（TODO のチェック・表・Mermaid・数式・注意書き・脚注・コードの色分け）。
- **コードの実行** — Python・Lean のタブに ▶。出力は右のペインに流れ、■ で止めます。Lean の誤りは赤、警告は琥珀色。
- **MCP サーバ** — AI がメモとアーカイブを読み、探し（grep）、新しいタブに書き、メモの中を置き換え（sed — 利用者は Ctrl+Z で戻せる）、
  入力フォームを出し、コードの実行を頼めます（確認の窓で利用者が承認したときだけ動く）。
  AI に見せたくないタブは、タブの右クリックで「AI に読ませない」にできます。
- **トレイ常駐** — ✕ でトレイにしまい、すぐ呼び出せます。サインインで起動も選べます。
- **日本語・English** — 表示の言語は設定画面の「一般」で選べます（既定は OS に合わせる）。MCP の案内と道具の説明は英語です。

## 動く環境

- **Windows 10・11**（WebView2）— 毎日使って確かめています。
- **macOS** — 実機での確認はしていません。GitHub Actions の macOS ランナーで、ビルド・自動テスト・起動時間・窓の配置までを確かめています。
  キー操作や日本語入力の手ざわりは確かめられていません。

## 入れ方

[リリース](https://github.com/betyourluck/pugillares/releases) から入れ物を取ってきます。

- Windows: `pugillares_x.y.z_x64-setup.exe`
- macOS: `pugillares_x.y.z_universal.dmg`

**署名していません。** Windows では SmartScreen が「WindowsによってPCが保護されました」と出すので、「詳細情報」→「実行」で進みます。
macOS では初回は Finder でアプリを右クリック →「開く」で開きます。

ソースから作るときは「開発」を見てください。

## 使い方

| キー | すること |
|---|---|
| Ctrl+T | 新しいタブ |
| Ctrl+W | タブを閉じる |
| Ctrl+Shift+T | 閉じたタブを開き直す（まとめて閉じたら、まとめて戻る） |
| Ctrl+S | タブをアーカイブにしまう |
| Ctrl+O | アーカイブの一覧から戻す |
| Ctrl+F | 検索と置換 |
| Alt+ドラッグ・Ctrl+ドラッグ・Shift+Alt+矢印 | 矩形選択 |
| Shift+F1 / Shift+F2 | キー操作の記録の始め・終わり / 再生（Ctrl+Shift+F2 で回数を指定） |
| F5 / Shift+F5 | Python・Lean のタブを実行 / 止める |
| F12 | プレビューをエディタの所まで広げる / 戻す（Esc でも戻る） |
| Shift+Alt+F | SQL を整形（SQL のタブで。選んでいればその部分だけ） |

macOS では Ctrl の代わりに ⌘ です。タブを右クリック（長押し）すると、固定する・AI に読ませない・まとめて閉じる・アーカイブにしまうなどのメニューが出ます（まとめて閉じても固定したタブは残ります。固定したタブは、固定を外すまでアーカイブにしまえません）。
エディタを右クリックすると、切り取り・コピー・貼り付け・すべて選択と、SQL のタブでは「SQL を整形」が出ます。
保持期間・言語・文字の大きさ・テーマはタイトルバーと道具の帯から、ほかは ⚙ の設定画面から変えます。設定画面の「エディタ」では、行番号を消すことと、空白・改行に印（半角空白は点線の枡、全角空白は枡、タブは `→`、改行は `↵`）を出すことを選べます。

### コードの実行

Python か Lean のタブで、アーカイブの左の ▶ を押します（F5 でも。Shift+F5 で止めます）。実行するのはそのとき画面に出ている本文です。

- Python: `python`（Mac は `python3`）を PATH から探します。
- Lean: `lean` を PATH から探します（[elan](https://github.com/leanprover/elan) で入れて `elan default stable`）。
  Lake のプロジェクトを設定すれば `lake env lean` で動き、Mathlib などを使えます。

道は設定画面の「実行」で書き換えられ、「確かめる」で版を見られます。

### MCP（AI から使う）

pugillares は起動している間、`http://127.0.0.1:39643/mcp` で MCP サーバ（Streamable HTTP）として待ち受けます。
このコンピュータの中からだけつながり、鍵（Bearer トークン）が要ります。

設定画面の「MCP」に登録コマンドが出るので、コピーして **ターミナルで実行** します（Claude Code の場合）:

```
claude mcp add --scope user --transport http pugillares http://127.0.0.1:39643/mcp --header "Authorization: Bearer <トークン>"
```

AI ができること:

| 道具 | すること |
|---|---|
| `list_notes` / `read_note` | タブの一覧と本文を読む |
| `list_archives` / `read_archive` | アーカイブを読む |
| `grep_notes` | メモとアーカイブを正規表現で探す |
| `create_note` | 新しいタブを足す |
| `replace_in_note` | メモの中を正規表現で置き換える（Ctrl+Z 1 回で戻る） |
| `ask_form` / `get_form_result` | JSON Schema から入力フォームを出し、答えを受け取る |
| `run_note` / `get_run_result` | Python・Lean のメモの実行を頼む（確認の窓で承認したときだけ動く） |

AI はタブを閉じられません。アーカイブを戻すのも利用者だけです。

**AI に読ませないタブ** — タブを右クリックして「AI に読ませない」を選ぶと、タブにロボットに斜線の印が付き、
AI からはそのタブが無いのと同じに見えます（一覧・本文・探す・置き換える・実行を頼む、のどれからも）。
印の付いたタブはアーカイブにしまえません（アーカイブのファイルは印を持てず、AI から読めてしまうため）。しまうときは印を外してからです。
**止めるのは MCP の道具だけです。** メモのファイルは平文なので（下の「メモの置き場」）、Claude Code のようにファイルを直接読める AI が開けば読めます。

## メモの置き場と注意

メモは 1 枚 1 ファイルで、ここに置かれます。

- Windows: `%APPDATA%\jp.outcasts.pugillares\notes\`
- macOS: `~/Library/Application Support/jp.outcasts.pugillares/notes/`

期限が来たメモはファイルを消して消えます。**SSD ではウェアレベリングのため、消したデータが物理的に残ることがあります。**
パスワードや秘密の鍵のように、確実に消えなければ困るものの置き場には使わないでください。

## 開発

要るもの: Node.js 24・Rust（stable）・[Tauri 2 の前提](https://v2.tauri.app/start/prerequisites/)。

```
cd app
npm install
npx tauri dev                 # 開発用に起動（本物のメモを使います）
npm test                      # 画面のテスト
npm run typecheck
cd src-tauri
cargo test                    # Rust のテスト
cargo clippy --all-targets
cd ..
npx tauri build --no-bundle   # app/src-tauri/target/release/pugillares(.exe)
```

設計の決定は `specs/`、名詞と型は `data_contract.yaml`、踏んだ罠は `failures.md` にあります。

## ライセンス

[MIT](LICENSE)
