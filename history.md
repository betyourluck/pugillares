# history — 作業ログ（追記専用）

過去のエントリは、その時点の事実として書き換えない。現状は CLAUDE.md と specs が正。

## 2026-12-10 — 起動、前身の調査、台帳の起票

- フォルダには前身の `trashnote.html`（66,585 バイト、2,075 行、2026-08-28 更新）だけがあった。git は無かった。
- 利用者がコンセプトを提示: 時間制限で消える編集用エディタを土台に、アーカイブとしてのファイル化 / MCP サーバ /
  JSON Schema からの入力フォームを足す。動機は VS Code の重さ、秀丸エディタが今の用途に合わないこと、メモ帳のバグと機能の少なさ。
  前身は「けっこう使っていた、便利だった」。
- 前身を読んだ。要点は spec 01「前身の挙動」と data_contract.yaml `predecessor_trashnote`。設計に効く事実は 3 つ:
  保持期間は作成時刻起点 / 保存先はブラウザの IndexedDB でブラウザの外から読めない / エディタ部品は Monaco（VS Code の部品）。
- 構成の案（Tauri 2 + Rust、メモを Rust 側へ、MCP は GUI の中の HTTP、フォームは出すツールと結果を取るツールに分ける、
  JSON Schema は一部だけ、エディタ部品は起動時間を測ってから選ぶ）を利用者に示した。**どれも未裁定。**
- `git init -b main`。台帳 4 点（CLAUDE.md・data_contract.yaml v0・failures.md・history.md）と `specs/01_volatile_editor_core.md` rev0 を起こした。
  `.gitignore` を足した。まだコミットしていない。
- 初回コミット d99c10a（台帳 4 点・spec 01 rev0・.gitignore・trashnote.html）。
- 利用者が spec 01 の U1〜U3 を決めた → rev1 の D2〜D4。
  - U1 保持期間の起点は作成時刻（前身と同じ）。利用者の言葉「より保存したいときはアーカイブにするか期限を伸ばせばいい」。
  - U2 メモ帳の置き換えは兼ねない。「エディタというより編集用のスクラッチパッドのほうが欲しいものとしては近い」。rev0 の P2 を撤回。
  - U3 Windows と Mac。Mac の計測をどこでするかを U8 として足した。
- data_contract.yaml v1: RetentionPolicy.basis を created に固定、Note.updated_at を外した。
- 利用者は Mac を持っていない → U8 を D5 にした: Mac は GitHub Actions の macOS ランナーで、ビルド・自動テスト・起動時間まで確かめる。
  ランナーの値は参考で、U4・U5 は Windows の実機の値で決める。Mac の見た目とキー操作は誰も使って確かめられない。
  ランナーには GitHub のリポジトリが要る（まだ無い。作るかと公開範囲は利用者が決める）。
