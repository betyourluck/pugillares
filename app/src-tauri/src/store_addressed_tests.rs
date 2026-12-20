//! 宛先付きタブ (spec 07 D4・D5・D8・D11・D12、data_contract Addressed) の置き場の決まり。

use super::*;
use crate::error::ErrorCode;
use crate::note::{ADDRESSED_UNREAD_LIMIT_MS, DeliveryState, Outcome, USER};

const HOUR: i64 = 3_600_000;
const T0: i64 = 1_800_000_000_000;

fn fresh() -> (tempfile::TempDir, NoteStore) {
    let tmp = tempfile::tempdir().unwrap();
    let (store, _) = NoteStore::open(tmp.path().join("notes")).unwrap();
    (tmp, store)
}

fn send(s: &mut NoteStore, from: &str, to: &str, state: DeliveryState) -> Note {
    s.create_addressed(T0, Language::Markdown, HOUR, format!("# {from}→{to}\n指令"), NewAddressed {
        to: to.into(),
        from: from.into(),
        state,
        in_reply_to: None, outcome: None,
    })
    .unwrap()
}

fn state(s: &NoteStore, id: &str) -> DeliveryState {
    s.get(T0, id).unwrap().addressed.unwrap().state
}

#[test]
fn 宛先付きタブは送り手と宛先と状態を持ち_本文と言語は作った時から変えられない() {
    let (_t, mut s) = fresh();
    let n = send(&mut s, "muse", "claude-code", DeliveryState::PendingApproval);
    let a = n.addressed.clone().unwrap();
    assert_eq!((a.from.as_str(), a.to.as_str(), a.state), ("muse", "claude-code", DeliveryState::PendingApproval));
    assert_eq!(a.state_changed_at_ms, T0);
    assert_eq!(n.title, "muse→claude-code");
    assert_eq!(s.update_content(T0, &n.id, "書き換え".into()).unwrap_err().code, ErrorCode::InvalidArgument, "D4");
    assert_eq!(s.set_language(T0, &n.id, Language::Python).unwrap_err().code, ErrorCode::InvalidArgument, "D4");
    // ファイルから読み直しても同じ
    let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
    assert_eq!(again.get(T0, &n.id).unwrap().addressed, Some(a));
}

#[test]
fn idの鍵は利用者のタブもほかのidどうしも見えるが_自分宛ては承認された後だけ() {
    let (_t, mut s) = fresh();
    let mine = s.create_with_content(T0, Language::Markdown, HOUR, "利用者のタブ".into()).unwrap();
    let pending = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    let open = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    let ids = |v: Vec<Note>| v.into_iter().map(|n| n.id).collect::<Vec<_>>();
    assert_eq!(ids(s.list_for_agent(T0, "cc")), vec![mine.id.clone(), open.id.clone()], "自分宛ての承認待ちは無いのと同じ (D3・D5)");
    assert_eq!(ids(s.list_for_agent(T0, "muse")), vec![mine.id.clone(), pending.id.clone(), open.id.clone()], "送り手は状態を読める (D5)");
    assert_eq!(ids(s.list_for_agent(T0, "dots")), vec![mine.id.clone(), pending.id.clone(), open.id.clone()], "ほかの ID どうしも見える (D14)");
    assert_eq!(s.get_for_agent(T0, "cc", &pending.id).unwrap_err().code, ErrorCode::NotFound);
    assert!(s.get_for_agent(T0, "cc", &mine.id).is_ok() && s.get_for_agent(T0, "dots", &open.id).is_ok());
    s.reject_addressed(T0 + 1, &pending.id).unwrap();
    assert_eq!(state(&s, &pending.id), DeliveryState::Rejected);
    assert!(s.get_for_agent(T0, "cc", &pending.id).is_err(), "却下も宛先から無いのと同じ");
    assert!(s.get_for_agent(T0, "muse", &pending.id).is_ok(), "送り手には却下が見える");
    s.set_hidden_from_ai(T0, &open.id, true).unwrap();
    assert!(s.list_for_agent(T0, "muse").iter().all(|n| n.id != open.id), "AI に読ませない印はどの鍵からも (spec 03 D10)");
    assert_eq!(s.get_for_agent(T0, "cc", &open.id).unwrap_err().code, ErrorCode::NotFound);
}

#[test]
fn 送るか断るかは承認待ちのときだけ選べる() {
    let (_t, mut s) = fresh();
    let n = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    let sent = s.approve_addressed(T0 + 5, &n.id).unwrap().addressed.unwrap();
    assert_eq!((sent.state, sent.state_changed_at_ms), (DeliveryState::Deliverable, T0 + 5));
    assert_eq!(s.approve_addressed(T0, &n.id).unwrap_err().code, ErrorCode::InvalidArgument);
    assert_eq!(s.reject_addressed(T0, &n.id).unwrap_err().code, ErrorCode::InvalidArgument);
    let plain = s.create_with_content(T0, Language::Markdown, HOUR, "宛先なし".into()).unwrap();
    assert_eq!(s.approve_addressed(T0, &plain.id).unwrap_err().code, ErrorCode::InvalidArgument);
}

#[test]
fn 宛先が初めて読んだら既読になり_送り手やほかの読みでは動かない() {
    let (_t, mut s) = fresh();
    let n = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    s.mark_read_by(T0 + 10, &n.id, "muse").unwrap();
    s.mark_read_by(T0 + 10, &n.id, USER).unwrap();
    assert_eq!(state(&s, &n.id), DeliveryState::Deliverable, "送り手・利用者の読みでは動かない (D8)");
    let read = s.mark_read_by(T0 + 20, &n.id, "cc").unwrap().addressed.unwrap();
    assert_eq!((read.state, read.read_at_ms, read.state_changed_at_ms), (DeliveryState::Read, Some(T0 + 20), T0 + 20));
    let again = s.mark_read_by(T0 + 99, &n.id, "cc").unwrap().addressed.unwrap();
    assert_eq!(again.read_at_ms, Some(T0 + 20), "初めての時だけ");
}

#[test]
fn 期限は読まれるまで作ってから7日_読まれたら読んだ時から送り手の期限() {
    let (_t, mut s) = fresh();
    let unread = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    let pending = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    assert_eq!(unread.expires_at_ms(), Some(T0 + ADDRESSED_UNREAD_LIMIT_MS), "送り手の 1h に関わらない (D8)");
    assert!(s.get(T0 + 2 * HOUR, &unread.id).is_ok(), "1h を過ぎても読まれるまでは残る");
    let read_at = T0 + 6 * 24 * HOUR;
    let n = s.mark_read_by(read_at, &unread.id, "cc").unwrap();
    assert_eq!(n.expires_at_ms(), Some(read_at + HOUR));
    assert_eq!(s.set_duration(read_at, &n.id, 6 * HOUR).unwrap().expires_at_ms(), Some(read_at + 6 * HOUR), "期限を変えれば読んだ時刻から");
    assert_eq!(s.sweep(read_at + 6 * HOUR), vec![n.id.clone()]);
    assert_eq!(s.sweep(T0 + ADDRESSED_UNREAD_LIMIT_MS), vec![pending.id.clone()], "承認待ちは 7 日で消える");
}

#[test]
fn 返信は自分宛てのタブにだけ_元の送り手へ_元は返信ありになる() {
    let (_t, mut s) = fresh();
    let order = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    let reply = |s: &mut NoteStore, from: &str, to: &str, orig: &str| {
        s.create_addressed(T0 + 30, Language::Markdown, HOUR, "結果".into(), NewAddressed {
            to: to.into(),
            from: from.into(),
            state: DeliveryState::Deliverable,
            in_reply_to: Some(orig.into()), outcome: None,
        })
    };
    assert_eq!(reply(&mut s, "dots", "muse", &order.id).unwrap_err().code, ErrorCode::NotFound, "宛先でない ID は元を見られない");
    assert_eq!(reply(&mut s, "muse", "cc", &order.id).unwrap_err().code, ErrorCode::NotFound, "送り手は自分宛てでないので返信にならない");
    assert_eq!(reply(&mut s, "cc", "dots", &order.id).unwrap_err().code, ErrorCode::InvalidArgument, "返信の宛先は元の送り手");
    assert_eq!(s.list(T0).len(), 1, "断ったときはタブを作らない");
    let r = reply(&mut s, "cc", "muse", &order.id).unwrap();
    assert_eq!(r.addressed.unwrap().in_reply_to, Some(order.id.clone()));
    let a = s.get(T0, &order.id).unwrap().addressed.unwrap();
    assert_eq!((a.state, a.read_at_ms), (DeliveryState::Replied, Some(T0 + 30)), "読まずに返したら既読の時刻も付ける (D12)");
    reply(&mut s, "cc", "muse", &order.id).unwrap();
    assert_eq!(s.get(T0, &order.id).unwrap().addressed.unwrap().state_changed_at_ms, T0 + 30, "2 本目からは変わらない");
}

#[test]
fn 消したidが関わるタブは状態を問わずその場で消え_ほかのタブは残る() {
    let (_t, mut s) = fresh();
    let pending = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    let unread = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    let read = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    s.mark_read_by(T0, &read.id, "cc").unwrap();
    let made = send(&mut s, "cc", "muse", DeliveryState::Deliverable);
    let rejected = send(&mut s, "cc", "muse", DeliveryState::PendingApproval);
    s.reject_addressed(T0, &rejected.id).unwrap();
    let others = send(&mut s, "muse", "dots", DeliveryState::Deliverable);
    let mine = s.create_with_content(T0, Language::Plaintext, HOUR, "ふつう".into()).unwrap();
    let mut gone = s.remove_addressed_involving("cc");
    gone.sort();
    let mut want = vec![pending.id, unread.id, read.id, made.id, rejected.id];
    want.sort();
    assert_eq!(gone, want, "宛先でも送り手でも、未読でも既読でも却下でも (D7 — 同じ名前を作り直しても読めないように)");
    let left: Vec<String> = s.list(T0).into_iter().map(|n| n.id).collect();
    assert_eq!(left, vec![others.id, mine.id]);
}

#[test]
fn ai_に読ませないタブは写しを送れない() {
    let (_t, mut s) = fresh();
    let secret = s.create_with_content(T0, Language::Plaintext, HOUR, "秘密".into()).unwrap();
    s.set_hidden_from_ai(T0, &secret.id, true).unwrap();
    assert_eq!(s.send_copy(T0, &secret.id, "muse").unwrap_err().code, ErrorCode::InvalidArgument, "写しは AI が読めるので、印と食い違う (D11)");
    assert_eq!(s.list(T0).len(), 1);
}

#[test]
fn 画面から送る写しは利用者からで確認なしに届き_元のタブはそのまま() {
    let (_t, mut s) = fresh();
    let mine = s.create_with_content(T0, Language::Python, 6 * HOUR, "print(1)".into()).unwrap();
    let copy = s.send_copy(T0 + 1, &mine.id, "muse").unwrap();
    assert_ne!(copy.id, mine.id);
    assert_eq!((copy.content.as_str(), copy.language, copy.duration_ms), ("print(1)", Language::Python, 6 * HOUR));
    let a = copy.addressed.unwrap();
    assert_eq!((a.from.as_str(), a.to.as_str(), a.state), (USER, "muse", DeliveryState::Deliverable));
    assert!(s.get(T0, &mine.id).unwrap().addressed.is_none(), "元は宛先なしのまま書ける");
    s.update_content(T0, &mine.id, "print(2)".into()).unwrap();
    let blank = s.create(T0, None, None).unwrap();
    assert_eq!(s.send_copy(T0, &blank.id, "muse").unwrap_err().code, ErrorCode::InvalidArgument, "空は送らない");
    assert_eq!(s.send_copy(T0, &mine.id, USER).unwrap_err().code, ErrorCode::InvalidArgument, "自分には送らない");
}

#[test]
fn 利用者宛ては開いた時に既読になる() {
    let (_t, mut s) = fresh();
    let to_user = send(&mut s, "muse", USER, DeliveryState::Deliverable);
    let read = s.mark_user_read(T0 + 7, &to_user.id).unwrap().addressed.unwrap();
    assert_eq!((read.state, read.read_at_ms), (DeliveryState::Read, Some(T0 + 7)));
    assert_eq!(s.mark_user_read(T0 + 9, &to_user.id).unwrap().addressed.unwrap().read_at_ms, Some(T0 + 7));
    let to_cc = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    assert_eq!(s.mark_user_read(T0, &to_cc.id).unwrap_err().code, ErrorCode::InvalidArgument);
}

#[test]
fn 承認の印は人が確かめて届けたときだけ付き_届いた後は変わらない() {
    let (_t, mut s) = fresh();
    let approved = |s: &NoteStore, id: &str| s.get(T0, id).unwrap().addressed.unwrap().approved;
    // 確認の窓で送ると付く (D17)
    let waited = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    assert!(!approved(&s, &waited.id), "承認待ちの間は付かない");
    s.approve_addressed(T0, &waited.id).unwrap();
    assert!(approved(&s, &waited.id), "確認の窓で送った");
    s.mark_read_by(T0, &waited.id, "cc").unwrap();
    assert!(approved(&s, &waited.id), "読まれても変わらない");
    // 断ったら付かない
    let declined = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    s.reject_addressed(T0, &declined.id).unwrap();
    assert!(!approved(&s, &declined.id));
    // 確認オフで届いたものは付かない
    let direct = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    assert!(!approved(&s, &direct.id), "誰も見ていない");
    // 利用者が画面から送った写しは人が書いたので付く
    let mine = s.create(T0, Some(Language::Markdown), Some(HOUR)).unwrap();
    s.update_content(T0, &mine.id, "# 利用者から\n頼み".into()).unwrap();
    let copy = s.send_copy(T0, &mine.id, "cc").unwrap();
    assert!(copy.addressed.as_ref().unwrap().approved);
    assert_eq!(copy.addressed.unwrap().from, USER);
    // ファイルから読み直しても同じ
    let dir = _t.path().join("notes");
    drop(s);
    let (s, _) = NoteStore::open(dir).unwrap();
    assert!(approved(&s, &waited.id) && !approved(&s, &direct.id) && !approved(&s, &declined.id) && approved(&s, &copy.id));
}

#[test]
fn 承認の印の無い古いファイルは付いていないと読む() {
    let json = r#"{"to":"cc","from":"muse","state":"deliverable","state_changed_at_ms":1}"#;
    let a: crate::note::Addressed = serde_json::from_str(json).unwrap();
    assert!(!a.approved, "欄の無いファイルは false (安全な側 — D17)");
}

// --- 往復の上限 (D20) ---

fn send_at(s: &mut NoteStore, now: i64, from: &str, to: &str, state: DeliveryState) -> Result<Note, CommandError> {
    s.create_addressed(now, Language::Markdown, HOUR, format!("# {from}→{to}\n{now}"), NewAddressed {
        to: to.into(),
        from: from.into(),
        state,
        in_reply_to: None, outcome: None,
    })
}

#[test]
fn 送り手のidごとに直近1時間に30枚まで_31枚目は断りタブは増えない() {
    let (_t, mut s) = fresh();
    for i in 0..ADDRESSED_PER_HOUR as i64 {
        send_at(&mut s, T0 + i, "cc", "muse", DeliveryState::Deliverable).unwrap();
    }
    let before = s.list(T0 + 100).len();
    let e = send_at(&mut s, T0 + 100, "cc", "muse", DeliveryState::Deliverable).unwrap_err();
    assert_eq!(e.code, ErrorCode::RateLimited);
    assert!(e.message.en.contains("60 min"), "あと何分で送れるか: {}", e.message.en);
    assert_eq!(s.list(T0 + 100).len(), before, "断ったらタブは作らない");
    assert_eq!(s.addressed_retry_after_ms(T0 + 100, "cc"), Some(HOUR - 100), "窓の中でいちばん古いタブが 1 時間を過ぎるまで");
    send_at(&mut s, T0 + 100, "muse", "cc", DeliveryState::Deliverable).expect("ほかの ID は別に数える");
    send_at(&mut s, T0 + HOUR, "cc", "muse", DeliveryState::Deliverable).expect("いちばん古いタブが 1 時間を過ぎたら送れる");
    assert_eq!(s.addressed_retry_after_ms(T0 + HOUR, "muse"), None);
}

#[test]
fn 承認待ち_断られた_返信も数え_利用者は数えない() {
    let (_t, mut s) = fresh();
    let to_cc = send_at(&mut s, T0, "muse", "cc", DeliveryState::Deliverable).unwrap();
    s.create_addressed(T0, Language::Markdown, HOUR, "返信".into(), NewAddressed {
        to: "muse".into(),
        from: "cc".into(),
        state: DeliveryState::Deliverable,
        in_reply_to: Some(to_cc.id.clone()), outcome: None,
    })
    .unwrap();
    let pending = send_at(&mut s, T0, "cc", "muse", DeliveryState::PendingApproval).unwrap();
    s.reject_addressed(T0, &pending.id).unwrap();
    for i in 2..ADDRESSED_PER_HOUR as i64 {
        send_at(&mut s, T0 + i, "cc", "muse", DeliveryState::PendingApproval).unwrap();
    }
    assert_eq!(send_at(&mut s, T0 + 50, "cc", "muse", DeliveryState::PendingApproval).unwrap_err().code, ErrorCode::RateLimited);
    let mine = s.create_with_content(T0, Language::Markdown, HOUR, "写し".into()).unwrap();
    for _ in 0..ADDRESSED_PER_HOUR + 5 {
        s.send_copy(T0 + 60, &mine.id, "cc").expect("利用者が画面から送るタブは数えない");
    }
}

#[test]
fn 利用者がタブを閉じればその分は数から外れる() {
    let (_t, mut s) = fresh();
    let mut ids = Vec::new();
    for i in 0..ADDRESSED_PER_HOUR as i64 {
        ids.push(send_at(&mut s, T0 + i, "cc", "muse", DeliveryState::Deliverable).unwrap().id);
    }
    assert!(send_at(&mut s, T0 + 100, "cc", "muse", DeliveryState::Deliverable).is_err());
    s.delete(&ids[5]).unwrap();
    send_at(&mut s, T0 + 100, "cc", "muse", DeliveryState::Deliverable).expect("今あるタブから数える");
}

#[test]
fn 宛先付きタブの写しは宛先なしで書けて_元のタブはそのまま() {
    let (_t, mut s) = fresh();
    let to_user = send(&mut s, "muse", USER, DeliveryState::Deliverable);
    s.set_language(T0, &to_user.id, Language::Python).unwrap_err();
    let copy = s.copy_note(T0 + 5, &to_user.id, 6 * HOUR).unwrap();
    assert_ne!(copy.id, to_user.id);
    assert_eq!((copy.content.as_str(), copy.language, copy.duration_ms, copy.created_at_ms), (to_user.content.as_str(), Language::Markdown, 6 * HOUR, T0 + 5));
    assert!(copy.addressed.is_none() && !copy.pinned && !copy.no_expiry, "宛先・固定・期限なしは写さない (D25)");
    s.update_content(T0 + 6, &copy.id, "直した".into()).expect("写しは書ける");
    assert_eq!(s.list(T0).last().unwrap().id, copy.id, "末尾に足す");
    let orig = s.get(T0, &to_user.id).unwrap();
    assert_eq!(orig.content, to_user.content, "元は凍結のまま (D4)");
    assert_eq!(orig.addressed.unwrap().state, DeliveryState::Deliverable, "写しを開いても元は既読にしない (D25)");
    // 状態は問わない — 断ったタブも写して直せる
    let rejected = send(&mut s, "muse", "cc", DeliveryState::PendingApproval);
    s.reject_addressed(T0 + 1, &rejected.id).unwrap();
    assert!(s.copy_note(T0 + 2, &rejected.id, HOUR).is_ok());
}

#[test]
fn 写しはai_に読ませない印を持ち_宛先なしやフォームのタブは写さない() {
    let (_t, mut s) = fresh();
    let secret = send(&mut s, "muse", USER, DeliveryState::Deliverable);
    s.set_hidden_from_ai(T0, &secret.id, true).unwrap();
    assert!(s.copy_note(T0, &secret.id, HOUR).unwrap().hidden_from_ai, "印の付いたタブの写しが AI に読めると印と食い違う");
    let plain = s.create_with_content(T0, Language::Plaintext, HOUR, "ふつう".into()).unwrap();
    assert_eq!(s.copy_note(T0, &plain.id, HOUR).unwrap_err().code, ErrorCode::InvalidArgument, "宛先付きタブだけ (D25)");
    assert!(s.copy_note(T0, "nope", HOUR).is_err());
    assert_eq!(s.copy_note(T0, &secret.id, 0).unwrap_err().code, ErrorCode::InvalidArgument, "保持期間は選べる値だけ");
}

fn reply_with(s: &mut NoteStore, at: i64, orig: &str, outcome: Option<Outcome>) -> Result<Note, CommandError> {
    s.create_addressed(at, Language::Markdown, HOUR, "止まった所\n詳しく".into(), NewAddressed {
        to: "muse".into(),
        from: "cc".into(),
        state: DeliveryState::Deliverable,
        in_reply_to: Some(orig.into()),
        outcome,
    })
}

#[test]
fn 返信の結果の状態は返信が持ち_元のタブには最新の返信の値を写す() {
    let (_t, mut s) = fresh();
    let order = send(&mut s, "muse", "cc", DeliveryState::Deliverable);
    let stuck = reply_with(&mut s, T0 + 10, &order.id, Some(Outcome::Blocked)).unwrap();
    assert_eq!(stuck.addressed.unwrap().outcome, Some(Outcome::Blocked));
    assert_eq!(s.get(T0, &order.id).unwrap().addressed.unwrap().reply_outcome, Some(Outcome::Blocked), "元のタブに写す (D24)");
    reply_with(&mut s, T0 + 20, &order.id, Some(Outcome::Done)).unwrap();
    assert_eq!(s.get(T0, &order.id).unwrap().addressed.unwrap().reply_outcome, Some(Outcome::Done), "いちばん新しい返信で決める");
    reply_with(&mut s, T0 + 30, &order.id, None).unwrap();
    assert_eq!(s.get(T0, &order.id).unwrap().addressed.unwrap().reply_outcome, None, "最新の返信が省いたら消す");
    reply_with(&mut s, T0 + 40, &order.id, Some(Outcome::Blocked)).unwrap();
    let (again, _) = NoteStore::open(s.dir().to_path_buf()).unwrap();
    assert_eq!(again.get(T0, &order.id).unwrap().addressed.unwrap().reply_outcome, Some(Outcome::Blocked), "ファイルから読み直しても同じ");
    assert_eq!(again.get(T0, &stuck.id).unwrap().addressed.unwrap().outcome, Some(Outcome::Blocked));
}

#[test]
fn 返信でないタブには結果の状態を付けられない() {
    let (_t, mut s) = fresh();
    let r = s.create_addressed(T0, Language::Markdown, HOUR, "頼み".into(), NewAddressed {
        to: "muse".into(),
        from: "cc".into(),
        state: DeliveryState::Deliverable,
        in_reply_to: None,
        outcome: Some(Outcome::Done),
    });
    assert_eq!(r.unwrap_err().code, ErrorCode::InvalidArgument, "outcome は返信だけ (D24)");
    assert!(s.list(T0).is_empty());
}
