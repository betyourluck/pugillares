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

## 2026-12-10（続き）— 構成の決定、P0 の計測（Windows）

- 利用者: 構成は Tauri + React か Vue + Rust のバックエンド → spec 01 D6。React か Vue かは U9。
- P0 を `bench/p0-startup/` に作った。Rust 側は共通で、画面だけ 6 種類（blank / vue / react / monaco / monaco-min / cm6）。
  `monaco-min`（Monaco の下限）は実装中に足した — `monaco-editor` の入口は全言語・LSP の部品まで読み込むと分かったため。
  計測は `measure.ps1`（台本が起動 → 窓のハンドル → 画面からの「入力できる」の知らせ → アプリが自分で終わる）。
- つまずき: sysinfo 0.40 で `System::new()` が `Result` を返すようになっていた（ビルド失敗 → 直した）/
  `pwsh -File` で `-Variants a,b` が 1 つの文字列になる（台本で分ける）/ メモリの数え方で PID の使い回しを踏んだ（failures #1）。
- 結果は spec 01「P0 の結果 — Windows」。温まった起動の `t_ready` は全種類 0.94〜0.99 秒で、差は 1 回ごとのばらつきより小さい。
  「Monaco は起動を重くする」という Neo の見立ては温まった起動では外れた。差が出たのはメモリと大きさ。
  VS Code は 11 回中 5 回で窓が出ず（原因は未調査）、メモ帳は毎回別のプロセスへ引き継いだ。
- D: が USB 接続の SSD だと分かったので、実行ファイルは C:（NVMe）の `%LOCALAPPDATA%\pugillares-p0\bin\` にコピーして測った。
- 利用者が U4 を決めた: エディタ部品は CodeMirror 6 → spec 01 D7。data_contract.yaml v2（Note.language の注記だけ）。
- U9 の検討: 利用者の問い「React のほうが主流か」に npm の直近 1 か月（2026-11-09〜12-08）のダウンロード数で答えた
  （react 11.7 億 / vue 1.15 億、`@rjsf/core` 834 万は React 専用、JSONForms は React 版 160 万 / Vue 版 25 万）。
  利用者の「Vue 3 のほうが新しい」には、npm の公開日で Vue 3.0.0 = 2020-09-18、React 19.0.0 = 2024-12-05 と示し、新しさは決め手に
  ならないと答えた。利用者が React に決めた（「JSON Schema でいろいろやりたい」）→ spec 01 D8。案 A4 の「JSON Schema は一部だけ」に
  見直しの印を付けた（spec 04 で決める）。
- 利用者が U5 を決めた: 起動時間の上限は 1.1 秒（この機械で `t_ready` の中央値）→ spec 01 D9。P1 の Done の条件に足した。
  P0 は Windows で Done（Mac は GitHub のリポジトリ待ち）。
- 利用者が D9 に補足:「秒数は絶対ではないが僕らはデザインや見た目より高速アプリを嗜好している」。D9 を関門から目安に改め
  （超えたら理由を書いて利用者が判断）、P1 の Done の条件もそれに合わせた。方針を D10（見た目より速さ）として書き、
  そこから導いた読み（重い UI 部品を入れない等）は Neo の読みと明記した。
- 利用者が D10 を訂正:「完全に速さをとると言うよりデザインと速さはバランスを取る。でも見た目にこだわり速さをおろそかにしない」。
  Neo は「ぶつかったら速さを取る」「重い見た目の部品は入れない」と広く読みすぎていた。D10 を「釣り合いを取る、ただし
  見た目のために速さをおろそかにしない」に書き直し、時間を食う見た目の工夫は測って示して利用者と決める形にした。
- P1 の設計を始めた（利用者の指示）。調べるだけの段: trashnote.html を読み直して機能を 22 項目に棚卸し、前身の穴を 4 つ見つけた
  （裏のタブは期限が過ぎても残る / Markdown プレビューが本文の HTML をそのまま描く / タブの切り替えで元に戻す履歴が消える /
  新しいメモの初期本文が「通常終了時に消去」と事実と違うことを書く）。spec 01「前身の挙動」の期限切れの記述を訂正した。
  利用者の他の Tauri アプリ 7 本の failures.md と実装を下位エージェントに読ませ、要所（Lorelei の write_atomic と窓の 3 秒の保険、
  Kataribe #56・#102）は自分で原文を確かめた。
- spec 01 P1 設計 rev1 と data_contract v3（Note・Language・NoteStore・commands・events・UiPrefs・BenchHook、全部 draft）を書いた。
  U6 は「引き継がない」案、U7 は棚卸しの案の列で、判断が要るのは U7-a ルーラー / b 印刷 / c 説明の窓 / d 窓の位置を覚える。
- 利用者が「案のとおりで」と答えた → spec 01 D11（前身のメモは引き継がない）・D12（棚卸しの案のとおり。印刷と説明の窓を落とし、
  窓の位置を覚えるのを足す）・D13（P1 設計 rev1 を採る。identifier は dev.pugillares.app）。data_contract v4 で accepted に。
  U7-a（桁のルーラー）は Neo が案を出さずに問いの形で書いていたので「案のとおり」では決まらないと読み、未決のまま残した。
- 利用者が U7-a を決めた: 桁のルーラーは残す → spec 01 D14。data_contract v5（UiPrefs.pugi.ruler を確定）。P1 に未決は無くなった。
- コミット 4fc4899（P1 設計。GitHub に載せ直した後は f05c95c）。続けて P1 を実装した（利用者の指示「コミットして実装へ」）。
  - Rust: note・store・lib（コマンド・期限切れの見張り・single-instance・window-state）・bench。テスト 20 本は初回から緑だったので、
    sweep を「1 件だけ消す」に壊して赤になることを確かめてから戻した。画面: host（CodeMirror の持ち主）・ruler・preview・ui。テスト 13 本、
    プレビューのエスケープを外して赤になることを確かめた。
  - 起動時間を「すぐ出す」「画面ができてから出す」の 2 形で測った（bench/app-startup）。最初の計測で隠す形の窓が約 55 ms で出たので
    調べ、2 つの罠を見つけた: window-state プラグインが見えていたかまで復元していた（failures #3）/ MainWindowHandle が Tao の内部の窓を
    拾っていた（failures #2 — P0 の t_window も同じ誤り。spec 01 の P0 の記述に印を付けた）。直した後: すぐ出す形 窓 86 ms・入力 919 ms、
    隠す形 窓 838 ms・入力 1038 ms。U10（窓を出す時機）を未決に足した。
  - computer-use はこの製品が起動メニューに無いので使えず、PrintWindow で画面をキャプチャして見た。エディタの地の色が oneDark の
    #282c34 のままだったので、Prec.highest で前身の色に揃えた。文字入力・日本語入力・タブ操作は利用者に確かめてもらう。
- 利用者が U10 を決めた: 窓は起動してすぐ出す（「すぐ出すのまま」）→ spec 01 D15。製品のコードは変えない。
- 利用者が P1 を実機で使った: 「速さは向上している」「エディタはこれでよい」。Markdown のプレビューは最初「まだ」と見えたが、
  後で「動きました」。画面のテストに「プレビューを開くと開いているメモの Markdown を描く」を足した（App.test.tsx。jsdom に無い
  ResizeObserver と Range の位置の API は test-setup.ts で空のものを足した）。初回から緑で、再現した不具合は無い。
- spec 02（アーカイブ）を起票した（rev0）。前身には書き出しが無いので、Lorelei の書き出しの規則（同じフォルダの tmp → rename）・
  rfd を Rust で開く形・NIK failures #9（rfd とテストの manifest）・Kataribe のフォルダを開く形を接地にした。
  未決 U1〜U7 に案を付けた: 決まったフォルダへダイアログなしで書く / メモは残って期限で消える / 同じメモは同じファイルを上書き /
  `{作成日時}_{タイトル}.{拡張子}` / 本文だけ UTF-8 / アプリでは開かない / Ctrl+S。
- 利用者が spec 02 の U1〜U7 を「案のとおりで」と決めた → D1〜D7。data_contract v7（Note.archive・ArchiveRecord・Archive・archive_note・open_archive_folder）。
- spec 02 P1 を実装した: Rust の archive.rs と NoteStore::archive、画面のアーカイブ・フォルダのボタン・Ctrl+S・タブの印・状態欄。
  テスト Rust 30 本・画面 16 本。フォルダの直下かの確かめと、アーカイブ前の flush を壊して赤を見た。
  画面のテストを並べると落ちたのは testing-library の片付け漏れ（failures #4）。
  起動時間が 1.18〜1.22 秒と出たので、足す前の版と交互に 6 回測り、機械の状態だったと確かめた（failures #5）。
  実機でのファイルの書き込み（利用者のドキュメント）は利用者に確かめてもらう。
- 利用者が spec 02 の形を直した: 「アーカイブを押したらタブから消えたほうがいい。そしてタブに復活させるときはアーカイブリストを
  開いてそこから選ぶとまた期限付きのタブができて、アーカイブにしたファイルが消えるイメージでした」→ spec 02 D8（rev2）。D2・D3・D6 を撤回。
  食い違いの元: rev1 の案をファイルの側の規則から組み立て、タブがどうなるかの動きで示さなかった。細部 U8〜U12 に案を付けた。
  rev1 の実装は未コミットで、名前・書き込み・フォルダの確かめ・計測は流用し、印と上書きは外す予定。
- 利用者が U8〜U12 を「案のとおりで」と決めた → spec 02 D9〜D13（rev3）。data_contract v8（ArchiveRecord・Note.archive を外し、
  ArchiveEntry・ArchiveResult・list_archives・restore_archive を足した）。P1 を作り直した: アーカイブでタブが消える・一覧の窓から戻すと
  ファイルが消える・Ctrl+O・Ctrl+Shift+T の取り消し。Neo が足した決まり（空のメモはしまわない・UTF-8 でない / 5 MB 超は戻さない）は spec に書いた。
  テスト Rust 32 本・画面 18 本、要所 3 か所を壊して赤を見た。起動時間 974 ms。
- コミット 0dcb8fd（spec 02 P1。GitHub に載せ直した後は 397134b）。spec 03（MCP）を起票した（rev0）。接地: Lorelei spec 03（GUI の中の Streamable HTTP・検査 3 つ・設定の窓）、
  NIK spec 03（rmcp 3.6 を hyper に載せる・isError で返す・トークンの扱い）、NIK failures #19（登録の 1 行を設定ファイルに貼って全部消えた）。
  spec 02 の反省（D8）から、先に「動きの流れ」（U1）を案で示し、細部 U2〜U5 は後に回した。
- spec 03 rev1: 利用者が動きの流れを案 A に決めた（D1 — AI は読む・新しいタブに書く。利用者のタブは書き換えない。アーカイブは読むだけ）。
  D1 から出るツール 5 本（list_notes / read_note / create_note / list_archives / read_archive）を書いた。
- spec 03 rev2: 利用者が U2〜U5 を案のとおりに決めた（D2 GUI の中の HTTP・D3 既定で待ち受け 39643・D4 状態欄の「● MCP」・D5 起動の道筋に載せない）。
  data_contract v9 を先に書き、P1・P2 をまとめて実装した（`src/mcp/`・`src/notes.rs`・`ui/McpSettings.tsx`）。NIK の作り（rmcp 3.6 + hyper）に倣った。
  テスト Rust 45 本・画面 20 本。壊して確かめて、画面のテスト 1 本が弱かったのを直した（failures #6）。shutdown の待ちを外してもテストは落ちない（競合が起きない）ことは spec に書いた。
  実行ファイル +5.09 MB、起動時間は交互 3 回で差が見分けられない。実物の exe（計測用 identifier）に HTTP で create_note / list_notes を呼べた。
- spec 03 P3（途中）: 利用者が dev 版を起動し登録した。Neo のセッションから 5 本のうち 4 本を呼んだ（読む・作る・断られる 2 件）。画面の見た目は利用者の確認待ち。
- spec 03 P3: 利用者が画面で確かめた（タブが切り替わらない・点・状態欄の知らせ）。P1〜P3 着地。read_archive の成功の場合だけ実機で未確認。
- spec 04（フォーム）を起票した（rev0）。利用者の像: AI が JSON Schema を送るとプレビュー側がフォームになり、完了で AI が定型の答えを受け取る。
  先に動きの流れ（U1）を案で示した: フォームのタブが末尾に増える（切り替えない）・右がフォーム・完了で答えを保存・AI は get_form_result で最長 4 分待って受け取る
  （HTTP の道具は 5 分で時間切れ — NIK spec 03 の調べ）。elicitation は画面が Claude Code 側になるので採らない。
- spec 04 rev1: 利用者が動きの流れを案 A・分かれ目 (a)(b)(c) を推した案に決めた（D1）。部品の大きさを作業場で測った: @rjsf/core 245 KB、
  ajv8 209 KB（new Function を使う — 製品の CSP script-src 'self' では動かない）、@cfworker/json-schema 22 KB（eval なし）。U2〜U6 に案を付けた。
- spec 04 rev2: 利用者が U2〜U6 を案のとおりに決めた（D2 rjsf + cfworker・D3 検証は画面・D4 Note.form・D5 ask_form / get_form_result・D6 アーカイブ）。
  data_contract v10 を先に書き、P0（rjsf に cfworker の検証をつなぐ）と P1（Rust・画面・アーカイブ）を実装した（`app/src/form/`）。
  テスト Rust 52 本・画面 26 本。壊して確かめた変異 11 個がすべて赤。罠 2 つを failures #7（rjsf の入口が ajv を読む）・#8（Python から呼ぶ bash が WSL）に書いた。
  本体の束 +1.56 KB・実行ファイル +0.18 MB、起動時間は spec 03 の版と交互 3 回で差が見分けられない。P2（実機で Neo とやり取り）は利用者の起動待ち。
- spec 04 P2: 利用者が新しい版を起動し、Neo のセッションでつなぎ直した。Neo が ask_form でフォームを出し、利用者が完了し、Neo が答えを受け取った。
  get_form_result の 240 秒の待ちは Claude Code に約 60 秒で打ち切られた（failures #9）。前もって決めてあった処方どおり既定を 50 秒にした（テストで赤 → 緑）。
  spec 04 rev3・P0〜P2 着地。利用者の声: ボタンはアイコンにしたいがデザインは後回し。
- spec 02 P1 の実機の確認: 利用者が Ctrl+S・Ctrl+Shift+T・「フォルダ」と他の道具・Ctrl+O から戻すを確かめ、Neo が MCP とフォルダで裏を取った。P1 Done。
  あわせて spec 03 の残り（read_archive の成功）と spec 04 D6（完了は答えをしまう・待ちは断る）も実機で確かめた。
  気づいたこと 2 つ（状態欄の失敗が成功と同じ青・JSON の題が `{`）を spec 02 に未決で残した。
- 見た目の小さな直し 4 つ: 利用者が 4 つの問いにどれも推した案で答えた（仕切りは今の並びのまま・アイコンはフォームの中だけ・題は 1 行目が記号だけならファイル名・失敗だけ赤）。
  spec 01 D16・D17、spec 02 D14、spec 04 D7、data_contract v11 を先に書き、それぞれ赤 → 緑を見てから実装した。Rust 54 本・画面 31 本。
  本体の束 +1.7 KB・フォームの束 +5.0 KB（lucide はフォームの束だけ）。起動時間は spec 04 の版と交互 3 回で差が見分けられない（`*-r*-ui-*`）。
  計測の 1 回目は PowerShell の作業フォルダが app/ のままで台本が見つからず、何も走らなかった（絶対パスでやり直した）。
- 見た目の小さな直し 4 つの実機の確認: Neo がフォームで確認項目を出し、利用者が答えた（アイコン・仕切り・赤い知らせ、どれも「よい」）。
  一覧の題は、利用者が「しまった」と言った時点ではまだしまわれておらず（Neo の調べでフォームのファイルは残り、JSON は無かった）、
  食い違いを確かめるフォームに答える間に、23:24 にしまわれた。一覧と MCP の題は「見た目の直しの確認」。食い違いはコードではなく時刻の前後だった。
- 名前: 利用者がラテン語の名の印象の薄さを気にし、rambling note などを考えた。Neo は「消える」が伝わらず note がメモ帳に寄るので勧めず、
  うたかた・水書き・このまま + 副題を示した。利用者は「このままで副題」に決めた（spec 01 D18）。GitHub に公開リポジトリ betyourluck/pugillares ができた。
  公開の前に履歴を調べ、spec 02 に利用者の機械のユーザー名入りのパスを書いていたのを見つけて消した。
- GitHub に載せ直した（README だけの最初のコミットの上に 11 コミットを並べ直し、spec 02 のユーザー名入りのパスを履歴から消した）。コミットの番号はすべて変わった。台帳に書いた古い番号には新しい番号を添えた。
- 前身の trashnote.html をリポジトリから外した（利用者の問い「消していいかな」に Neo が推した）。挙動の要点は spec 01、保存の形は data_contract に写してあり、
  前身のメモは引き継がない（spec 01 D11）ので読む場面が無い。本体は git の履歴（7fb14c1）に残る。CLAUDE.md・spec 01・data_contract の参照を直した。
- 2026-12-11 タイトルバー: 利用者「Fuseforks などのようにウインドウタイトルバーは WebForm で作りたい。そのほうが改造がらくなので」。
  Fuseforks の TitleBar.vue（decorations:false・data-tauri-drag-region・窓の権限）と Kataribe #90（close → destroy の権限）を読んだ。
  問い 2 つ（タブ列と一体 / 独立した 1 段、Mac は OS のボタンを残す / 画面で描く）に利用者はどちらも推した案を採った（spec 01 D19）。
  テストを先に赤にして実装し、起動時間を交互に 5 回測った（差は見分けられない。機械が重い夜で外れ 2 回）。
- 利用者「ボタンやバーの操作は問題ありませんが OS の Window バーがまだ出ています」。計測用の版は出ず本物の版だけ出た。
  Mac 用の設定が重なる説は外れ。Cargo.toml の window-state を見て、`.window-state.json` の `"decorated": true` を見つけた（failures #10）。
  覚えるものから DECORATIONS を外し、本物の release 版を Neo が一度起動して撮り、バーが消えたのを確かめた（閉じるは窓を閉じる道筋で）。
- 利用者が実機で OS のバーが消えたのを確かめた（「OS のバーが消えたよ、コミットして」）。
- 利用者「1 点修正してから Push したい。Markdown の表の中の <br> を改行にしたい」（AI が書いた CPI の表で `<br>` が文字のまま出ていた）。
  属性の無い `<br>` だけを通す形にした（spec 01 D20）。テストを先に赤で見た。利用者が実機で表の改行を確かめた。
- 2026-12-11 区切り: 台帳を整えて sleep。次は Mac の確認（spec 01 D5）。
