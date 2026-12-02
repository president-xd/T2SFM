//! Tests for the money logic and the two-computer merge.

use crate::billing::{generate_inner, query_invoices, GenerateInput, InvoiceFilter};
use crate::db::{self, new_id, now_ms};
use crate::ledger;
use crate::payments::{collect_info_inner, collect_inner, CollectInput};
use crate::sync::{merge_into_local, replace_local};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};

fn tmpdir() -> PathBuf {
    let d = std::env::temp_dir().join(format!("fms-test-{}", new_id()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

struct Seed {
    class_id: String,
    student_id: String,
    campus_id: String,
}

fn seed(conn: &Connection) -> Seed {
    let now = now_ms();
    let campus_id = new_id();
    conn.execute("INSERT INTO campuses (id, name, code, sort_order, created_at, updated_at) VALUES (?1, 'Jamshoro Campus', 'JAM', 1, ?2, ?2)", params![campus_id, now]).unwrap();
    let class_id = new_id();
    conn.execute("INSERT INTO classes (id, campus_id, name, sections, sort_order, created_at, updated_at) VALUES (?1, ?3, 'Class 3', 'A', 1, ?2, ?2)", params![class_id, now, campus_id]).unwrap();
    let tuition = new_id();
    let annual = new_id();
    conn.execute("INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?3, 'Tuition Fee', 'monthly', '', 1, 1, ?2, ?2)", params![tuition, now, campus_id]).unwrap();
    conn.execute("INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?3, 'Annual Charges', 'monthly', '4', 2, 1, ?2, ?2)", params![annual, now, campus_id]).unwrap();
    for (head, amount) in [(&tuition, 500000i64), (&annual, 300000)] {
        conn.execute(
            "INSERT INTO class_fees (id, class_id, fee_head_id, amount, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![format!("{class_id}:{head}"), class_id, head, amount, now],
        )
        .unwrap();
    }
    let student_id = new_id();
    conn.execute(
        "INSERT INTO students (id, campus_id, admission_no, name, father_name, class_id, section, status, created_at, updated_at) VALUES (?1, ?4, '101', 'Ayesha', 'Imran', ?2, 'A', 'active', ?3, ?3)",
        params![student_id, class_id, now, campus_id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO concessions (id, student_id, fee_head_id, kind, value, reason, created_at, updated_at) VALUES (?1, ?2, ?3, 'percent', 50, 'Staff child', ?4, ?4)",
        params![format!("{student_id}:{tuition}"), student_id, tuition, now],
    )
    .unwrap();
    Seed { class_id, student_id, campus_id }
}

fn gen(conn: &Connection, period: &str, due: &str) -> crate::billing::GenerateResult {
    let campus_id: String = conn.query_row("SELECT id FROM campuses ORDER BY sort_order LIMIT 1", [], |r| r.get(0)).unwrap();
    let input = GenerateInput {
        period: period.into(),
        months: 1,
        class_ids: vec![],
        student_ids: vec![],
        issue_date: format!("{period}-01"),
        due_date: due.into(),
        due_day: 10,
        note: String::new(),
        dry_run: false,
    };
    generate_inner(conn, &input, "tester", &campus_id).unwrap()
}

fn pay(conn: &Connection, student: &str, amount: i64, discount: i64) -> Option<String> {
    collect_inner(
        conn,
        &CollectInput {
            student_id: student.into(),
            amount,
            date: db::today(),
            method: "cash".into(),
            reference: String::new(),
            note: String::new(),
            discount,
            discount_reason: "test".into(),
            fine: 0,
            fine_invoice_ids: vec![],
            bank_account_id: String::new(),
            proof: None,
        },
        "tester",
    )
    .unwrap()
}

#[test]
fn vouchers_apply_concessions_and_are_not_duplicated() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);

    let r = gen(&conn, "2026-04", "2026-04-10");
    assert_eq!(r.created, 1);
    // Tuition 5000 - 50% concession + Annual 3000 (April only) = 5500.00
    assert_eq!(r.total_amount, 550000);

    let again = gen(&conn, "2026-04", "2026-04-10");
    assert_eq!(again.created, 0);
    assert_eq!(again.skipped_existing, 1);

    let may = gen(&conn, "2026-05", "2026-05-10");
    assert_eq!(may.total_amount, 250000, "annual charges only in April");

    let (billed, paid) = ledger::student_balance(&conn, &s.student_id).unwrap();
    assert_eq!((billed, paid), (800000, 0));
    let _ = (s.class_id, s.campus_id);
}

#[test]
fn payments_are_applied_oldest_voucher_first() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    gen(&conn, "2026-04", "2026-04-10");
    gen(&conn, "2026-05", "2026-05-10");

    let pid = pay(&conn, &s.student_id, 600000, 0).expect("payment id");
    let inv = query_invoices(&conn, &InvoiceFilter { student_id: s.student_id.clone(), ..Default::default() }).unwrap();
    let apr = inv.iter().find(|i| i.calc.period == "2026-04").unwrap();
    let may = inv.iter().find(|i| i.calc.period == "2026-05").unwrap();
    assert_eq!(apr.calc.status, "paid");
    assert_eq!(may.calc.status, "partial");
    assert_eq!(may.calc.balance, 200000);

    let alloc = ledger::payment_allocations(&conn, &s.student_id).unwrap();
    let a = &alloc[&pid];
    assert_eq!(a.iter().map(|x| x.amount).collect::<Vec<_>>(), vec![550000, 50000]);

    // Discount-only settlement: no receipt, May becomes paid.
    assert!(pay(&conn, &s.student_id, 0, 200000).is_none());
    let inv = query_invoices(&conn, &InvoiceFilter { student_id: s.student_id.clone(), ..Default::default() }).unwrap();
    assert!(inv.iter().all(|i| i.calc.status == "paid"));

    // Overpayment becomes an advance.
    let p2 = pay(&conn, &s.student_id, 10000, 0).unwrap();
    let alloc = ledger::payment_allocations(&conn, &s.student_id).unwrap();
    assert_eq!(alloc[&p2][0].invoice_id, "");
    let (b, p) = ledger::student_balance(&conn, &s.student_id).unwrap();
    assert_eq!(b - p, -10000);
}

#[test]
fn receipt_numbers_are_sequential_per_computer() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    gen(&conn, "2026-04", "2026-04-10");
    let a = pay(&conn, &s.student_id, 1000, 0).unwrap();
    let b = pay(&conn, &s.student_id, 1000, 0).unwrap();
    let no = |id: &str| conn.query_row("SELECT receipt_no FROM payments WHERE id = ?1", [id], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(no(&a), "JAM-1-00001");
    assert_eq!(no(&b), "JAM-1-00002");
    let campus: String = conn.query_row("SELECT campus_id FROM payments WHERE id = ?1", [&a], |r| r.get(0)).unwrap();
    assert_eq!(campus, s.campus_id);
}

#[test]
fn late_fine_is_suggested_once() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    crate::settings::put(&conn, "late_fee_mode", "fixed").unwrap();
    crate::settings::put(&conn, "late_fee_amount", "20000").unwrap();
    gen(&conn, "2020-01", "2020-01-10"); // long overdue

    let info = collect_info_inner(&conn, &s.student_id).unwrap();
    assert_eq!(info.suggested_fine, 20000);
    let ids: Vec<String> = info.fine_lines.iter().map(|f| f.invoice_id.clone()).collect();
    collect_inner(
        &conn,
        &CollectInput {
            student_id: s.student_id.clone(),
            amount: 100,
            date: db::today(),
            method: "cash".into(),
            reference: String::new(),
            note: String::new(),
            discount: 0,
            discount_reason: String::new(),
            fine: 20000,
            fine_invoice_ids: ids,
            bank_account_id: String::new(),
            proof: None,
        },
        "tester",
    )
    .unwrap();
    let info = collect_info_inner(&conn, &s.student_id).unwrap();
    assert_eq!(info.suggested_fine, 0, "fine must not be suggested twice");
    // 2500 tuition after concession + 200 fine - 1 paid
    assert_eq!(info.balance, 250000 + 20000 - 100);
}

/// Consistent snapshot of a database, like the full copy sent online.
fn snapshot(conn: &Connection, path: &Path) {
    let _ = std::fs::remove_file(path);
    conn.execute("VACUUM INTO ?1", [path.to_string_lossy().to_string()]).unwrap();
    let c = Connection::open(path).unwrap();
    c.execute_batch("PRAGMA journal_mode = DELETE; DELETE FROM sync_meta; DELETE FROM pending_changes; DELETE FROM applied_packs;").unwrap();
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn two_computers_working_offline_converge_without_losing_anything() {
    let dir = tmpdir();
    let a = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&a);
    gen(&a, "2026-04", "2026-04-10");

    // Computer A registers itself when it signs in; B starts from A's Drive copy and registers too.
    db::device_code(&a).unwrap();
    snapshot(&a, &dir.join("drive.db"));
    std::fs::copy(dir.join("drive.db"), dir.join("b.db")).unwrap();
    let b = db::open(&dir.join("b.db")).unwrap();
    assert_eq!(db::device_code(&b).unwrap(), 2, "second computer gets its own number");

    // Both work offline.
    let pa = pay(&a, &s.student_id, 1000, 0).unwrap();
    a.execute("UPDATE students SET phone = 'A-phone', updated_at = ?1 WHERE id = ?2", params![now_ms(), s.student_id]).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    let pb = pay(&b, &s.student_id, 2000, 0).unwrap();
    b.execute("UPDATE students SET phone = 'B-phone', updated_at = ?1 WHERE id = ?2", params![now_ms(), s.student_id]).unwrap();
    // B also generates May vouchers, and A generates the same month: deterministic ids, no duplicates.
    gen(&a, "2026-05", "2026-05-10");
    gen(&b, "2026-05", "2026-05-10");
    // A deletes the concession.
    db::soft_delete(&a, "concessions", &format!("{}:{}", s.student_id, a.query_row("SELECT fee_head_id FROM concessions", [], |r| r.get::<_, String>(0)).unwrap())).unwrap();

    // B uploads first, then A syncs: download B's copy, merge, upload.
    snapshot(&b, &dir.join("drive.db"));
    let (a_ahead, merged) = merge_into_local(&a, &dir.join("drive.db")).unwrap();
    assert!(a_ahead, "A has a payment Drive does not have");
    assert!(merged > 0);
    snapshot(&a, &dir.join("drive.db"));
    // B syncs.
    let (b_ahead, _) = merge_into_local(&b, &dir.join("drive.db")).unwrap();
    assert!(!b_ahead, "everything B had is already on Drive");

    for c in [&a, &b] {
        assert_eq!(count(c, &format!("SELECT COUNT(*) FROM payments WHERE id IN ('{pa}', '{pb}')")), 2);
        assert_eq!(count(c, "SELECT COUNT(*) FROM invoices WHERE deleted = 0"), 2, "May voucher not duplicated");
        assert_eq!(count(c, "SELECT COUNT(*) FROM concessions WHERE deleted = 0"), 0, "delete propagated");
        let phone: String = c.query_row("SELECT phone FROM students WHERE id = ?1", [&s.student_id], |r| r.get(0)).unwrap();
        assert_eq!(phone, "B-phone", "latest edit wins");
    }
    // Same receipt number on two computers is impossible: different computer codes.
    let codes: Vec<String> = {
        let mut st = a.prepare("SELECT receipt_no FROM payments ORDER BY receipt_no").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    };
    assert_eq!(codes.len(), 2);
    assert_ne!(codes[0], codes[1]);

    // Merging must not count as a local change (otherwise computers would upload forever).
    let seq_before = db::change_seq(&b).unwrap();
    merge_into_local(&b, &dir.join("drive.db")).unwrap();
    assert_eq!(db::change_seq(&b).unwrap(), seq_before);
}

#[test]
fn restore_replaces_everything() {
    let dir = tmpdir();
    let a = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&a);
    snapshot(&a, &dir.join("backup.db"));
    gen(&a, "2026-04", "2026-04-10");
    pay(&a, &s.student_id, 5000, 0);
    replace_local(&a, &dir.join("backup.db")).unwrap();
    assert_eq!(count(&a, "SELECT COUNT(*) FROM invoices"), 0);
    assert_eq!(count(&a, "SELECT COUNT(*) FROM payments"), 0);
    assert_eq!(count(&a, "SELECT COUNT(*) FROM students"), 1);
}

#[test]
fn campuses_keep_their_data_apart() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    let now = now_ms();
    let other = new_id();
    conn.execute("INSERT INTO campuses (id, name, code, sort_order, created_at, updated_at) VALUES (?1, 'Second Campus', 'SEC', 2, ?2, ?2)", params![other, now]).unwrap();
    let r = generate_inner(
        &conn,
        &GenerateInput {
            period: "2026-04".into(),
            months: 1,
            class_ids: vec![],
            student_ids: vec![],
            issue_date: "2026-04-01".into(),
            due_date: "2026-04-10".into(),
            due_day: 10,
            note: String::new(),
            dry_run: false,
        },
        "tester",
        &other,
    )
    .unwrap();
    assert_eq!(r.students, 0, "the other campus has no students");
    let mine = query_invoices(&conn, &InvoiceFilter { campus_id: s.campus_id.clone(), ..Default::default() }).unwrap();
    let theirs = query_invoices(&conn, &InvoiceFilter { campus_id: other.clone(), ..Default::default() }).unwrap();
    assert_eq!(mine.len(), 0);
    gen(&conn, "2026-04", "2026-04-10");
    let mine = query_invoices(&conn, &InvoiceFilter { campus_id: s.campus_id.clone(), ..Default::default() }).unwrap();
    assert_eq!(mine.len(), 1);
    assert!(theirs.is_empty());
}

#[test]
fn damaged_data_file_is_set_aside_not_lost() {
    let dir = tmpdir();
    std::fs::write(dir.join("fee-data.db"), b"this is not a database at all, it was cut off by a power failure").unwrap();
    let (conn, problem) = crate::backup::open_or_quarantine(&dir).unwrap();
    assert!(problem.is_some());
    assert!(db::healthy(&conn));
    let kept = std::fs::read_dir(dir.join("damaged")).unwrap().count();
    assert_eq!(kept, 1, "the damaged file is kept for inspection");
}


/// Add a student the way the app does (copying the class fee as the student's own fee).
fn admit(conn: &Connection, campus: &str, class: &str, name: &str, fee_start: &str) -> String {
    let st = crate::students::Student {
        name: name.into(),
        class_id: class.into(),
        campus_id: campus.into(),
        status: "active".into(),
        admission_date: format!("{fee_start}-01"),
        fee_start: fee_start.into(),
        ..Default::default()
    };
    let id = crate::students::upsert_student(conn, &st).unwrap();
    crate::fees::copy_class_fees(conn, &id, class, now_ms()).unwrap();
    id
}

fn voucher_total(conn: &Connection, student: &str, period: &str) -> i64 {
    conn.query_row(
        "SELECT COALESCE(SUM(ii.amount), 0) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         WHERE i.student_id = ?1 AND i.period = ?2 AND i.deleted = 0 AND ii.deleted = 0",
        params![student, period],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn old_and_new_students_keep_their_own_fee_and_both_get_the_increase() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let now = now_ms();
    let campus = new_id();
    conn.execute("INSERT INTO campuses (id, name, code, sort_order, created_at, updated_at) VALUES (?1, 'Jamshoro Campus', 'JAM', 1, ?2, ?2)", params![campus, now]).unwrap();
    let (c1, c2) = (new_id(), new_id());
    for (id, name, order) in [(&c1, "Class 1", 1), (&c2, "Class 2", 2)] {
        conn.execute("INSERT INTO classes (id, campus_id, name, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)", params![id, campus, name, order, now]).unwrap();
    }
    let tuition = new_id();
    conn.execute("INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?2, 'Tuition Fee', 'monthly', '', 1, 1, ?3, ?3)", params![tuition, campus, now]).unwrap();
    let set_class_fee = |class: &str, amount: i64| {
        conn.execute(
            "INSERT INTO class_fees (id, class_id, fee_head_id, amount, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET amount = excluded.amount, updated_at = class_fees.updated_at + 1",
            params![format!("{class}:{tuition}"), class, tuition, amount, now_ms()],
        )
        .unwrap();
    };
    set_class_fee(&c1, 300000); // January: Rs. 3,000
    let old = admit(&conn, &campus, &c1, "Old Student", "2026-01");
    let failed = admit(&conn, &campus, &c1, "Kept Back", "2026-01");
    set_class_fee(&c1, 400000); // September admissions pay Rs. 4,000
    let new = admit(&conn, &campus, &c1, "New Student", "2026-09");
    set_class_fee(&c2, 500000);

    let gen = |period: &str| {
        let input = GenerateInput {
            period: period.into(),
            months: 1,
            class_ids: vec![],
            student_ids: vec![],
            issue_date: format!("{period}-01"),
            due_date: format!("{period}-10"),
            due_day: 10,
            note: String::new(),
            dry_run: false,
        };
        generate_inner(&conn, &input, "tester", &campus).unwrap()
    };
    gen("2026-10");
    assert_eq!(voucher_total(&conn, &old, "2026-10"), 300000, "old student keeps Rs. 3,000");
    assert_eq!(voucher_total(&conn, &new, "2026-10"), 400000, "new student pays Rs. 4,000");

    use crate::fees::{promote_inner, FeeIncrement, PromotionInput, PromotionMove};
    let input = PromotionInput {
        moves: vec![
            PromotionMove { student_id: old.clone(), action: "promote".into(), to_class_id: c2.clone(), to_section: String::new() },
            PromotionMove { student_id: new.clone(), action: "promote".into(), to_class_id: c2.clone(), to_section: String::new() },
            PromotionMove { student_id: failed.clone(), action: "keep".into(), to_class_id: String::new(), to_section: String::new() },
        ],
        increments: vec![FeeIncrement { from_class_id: c1.clone(), fee_head_id: tuition.clone(), amount: 20000 }],
        increase_kept_back: false,
        new_session: "2027-28".into(),
    };
    let r = promote_inner(&conn, &input, &campus).unwrap();
    assert_eq!((r.promoted, r.kept_back, r.fees_increased), (2, 1, 2));

    gen("2026-11");
    assert_eq!(voucher_total(&conn, &old, "2026-11"), 320000, "3,000 + 200");
    assert_eq!(voucher_total(&conn, &new, "2026-11"), 420000, "4,000 + 200");
    assert_eq!(voucher_total(&conn, &failed, "2026-11"), 300000, "kept back, no increase");
    let class_of = |id: &str| conn.query_row("SELECT class_id FROM students WHERE id = ?1", [id], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(class_of(&old), c2);
    assert_eq!(class_of(&failed), c1);
}

#[test]
fn twelve_months_start_from_each_students_fee_start_month() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    conn.execute("UPDATE students SET fee_start = '2026-09' WHERE id = ?1", [&s.student_id]).unwrap();
    let input = GenerateInput {
        period: "2026-02".into(),
        months: 12,
        class_ids: vec![],
        student_ids: vec![],
        issue_date: "2026-02-01".into(),
        due_date: "2026-02-10".into(),
        due_day: 12,
        note: String::new(),
        dry_run: false,
    };
    let r = generate_inner(&conn, &input, "tester", &s.campus_id).unwrap();
    assert_eq!(r.months.len(), 12);
    assert_eq!(r.created, 5, "September to January");
    assert_eq!(r.skipped_not_started, 7, "February to August are before the fee start");
    let due: String = conn.query_row("SELECT due_date FROM invoices WHERE period = '2026-11'", [], |r| r.get(0)).unwrap();
    assert_eq!(due, "2026-11-12", "later months use the due day");
    // Making the same year again creates nothing new.
    let again = generate_inner(&conn, &input, "tester", &s.campus_id).unwrap();
    assert_eq!(again.created, 0);
    assert_eq!(again.skipped_existing, 5);
}


#[test]
fn change_files_carry_only_changed_rows_between_computers() {
    let dir = tmpdir();
    let a = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&a);
    gen(&a, "2026-04", "2026-04-10");
    snapshot(&a, &dir.join("drive.db"));
    a.execute("DELETE FROM pending_changes", []).unwrap(); // the full copy is in Drive now
    std::fs::copy(dir.join("drive.db"), dir.join("b.db")).unwrap();
    let b = db::open(&dir.join("b.db")).unwrap();
    assert_eq!(db::pending_rows(&b).unwrap(), 0);

    let pid = pay(&a, &s.student_id, 1234, 0).unwrap();
    let pending = db::pending_rows(&a).unwrap();
    assert!((1..10).contains(&pending), "only the changed rows are queued, got {pending}");
    let (bytes, rows) = crate::sync::build_pack(&a, db::change_seq(&a).unwrap()).unwrap();
    assert_eq!(rows, pending);
    assert!(bytes.len() < 4000, "a payment is a small change file, got {} bytes", bytes.len());

    let seq_b = db::change_seq(&b).unwrap();
    assert!(crate::sync::apply_pack(&b, &bytes).unwrap() >= 1);
    assert_eq!(count(&b, &format!("SELECT COUNT(*) FROM payments WHERE id = '{pid}'")), 1);
    assert_eq!(db::change_seq(&b).unwrap(), seq_b, "applying another computer's changes is not a local change");
    assert_eq!(db::pending_rows(&b).unwrap(), 0);
    assert_eq!(crate::sync::apply_pack(&b, &bytes).unwrap(), 0, "applying the same file twice changes nothing");
}

/// Stress test with the dummy setup file (thousands of students). Run with:
///   $env:FMS_STRESS_FILE = "...\SmartSchoolFees-Setup.xlsx"; cargo test --release --lib stress -- --ignored --nocapture
#[test]
#[ignore]
fn stress_thousands_of_students() {
    use std::time::Instant;
    let file = std::env::var("FMS_STRESS_FILE").expect("set FMS_STRESS_FILE to the setup file");
    let dir = tmpdir();
    let mut conn = db::open(&dir.join("big.db")).unwrap();
    let mut report: Vec<(String, String)> = Vec::new();
    let mut note = |what: &str, t: Instant, extra: String| {
        let line = (what.to_string(), format!("{:>8.0} ms  {extra}", t.elapsed().as_secs_f64() * 1000.0));
        println!("{:<55} {}", line.0, line.1);
        report.push(line);
    };

    // 1. Load the setup file
    let t = Instant::now();
    let summary = crate::setup_file::inspect_setup_file_sync(&file).unwrap();
    note("Check the setup file", t, format!("{} students, {} warnings", summary.students, summary.warnings.len()));
    let t = Instant::now();
    let tx = conn.transaction().unwrap();
    let (first_campus, _) = crate::setup_file::import_into(&tx, &file, "admin", "Administrator").unwrap();
    tx.commit().unwrap();
    let students: i64 = count(&conn, "SELECT COUNT(*) FROM students");
    note("Load everything from the setup file", t, format!("{students} students"));
    assert!(students >= 2000);

    let campuses: Vec<String> = {
        let mut st = conn.prepare("SELECT id FROM campuses ORDER BY sort_order").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    };
    assert_eq!(campuses[0], first_campus);

    // 2. A full year of vouchers for both campuses (August 2026 to July 2027)
    for (i, campus) in campuses.iter().enumerate() {
        let input = GenerateInput {
            period: "2026-08".into(),
            months: 12,
            class_ids: vec![],
            student_ids: vec![],
            issue_date: "2026-08-01".into(),
            due_date: "2026-08-10".into(),
            due_day: 10,
            note: String::new(),
            dry_run: false,
        };
        let t = Instant::now();
        let check = generate_inner(&conn, &GenerateInput { dry_run: true, ..input.clone() }, "admin", campus).unwrap();
        note(&format!("Check a year of vouchers, campus {}", i + 1), t, format!("{} would be made", check.created));
        let t = Instant::now();
        let tx = conn.transaction().unwrap();
        let r = generate_inner(&tx, &input, "admin", campus).unwrap();
        tx.commit().unwrap();
        note(
            &format!("Make a year of vouchers, campus {}", i + 1),
            t,
            format!("{} vouchers, {} skipped before fee start", r.created, r.skipped_not_started),
        );
    }
    let invoices = count(&conn, "SELECT COUNT(*) FROM invoices");
    let items = count(&conn, "SELECT COUNT(*) FROM invoice_items");

    // 3. Payments: most families pay most months, about 15% are behind.
    let t = Instant::now();
    let ids: Vec<(String, i64)> = {
        let mut st = conn
            .prepare(
                "SELECT i.student_id, SUM(ii.amount) FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
                 WHERE i.period <= '2027-01' GROUP BY i.student_id",
            )
            .unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect()
    };
    let mut payments = 0;
    let tx = conn.transaction().unwrap();
    for (n, (sid, owed)) in ids.iter().enumerate() {
        let share = if n % 7 == 0 { 40 } else { 100 };
        let mut left = owed * share / 100;
        let parts = 1 + (n % 5) as i64;
        let each = (left / parts).max(1);
        while left > 0 {
            let amount = each.min(left);
            collect_inner(
                &tx,
                &CollectInput {
                    student_id: sid.clone(),
                    amount,
                    date: "2026-12-15".into(),
                    method: if n % 3 == 0 { "bank".into() } else { "cash".into() },
                    reference: String::new(),
                    note: String::new(),
                    discount: 0,
                    discount_reason: String::new(),
                    fine: 0,
                    fine_invoice_ids: vec![],
                    bank_account_id: String::new(),
                    proof: None,
                },
                "admin",
            )
            .unwrap();
            payments += 1;
            left -= amount;
        }
    }
    tx.commit().unwrap();
    note("Record payments", t, format!("{payments} payments, {:.1} ms each", t.elapsed().as_secs_f64() * 1000.0 / payments as f64));

    // 4. Everyday screens
    let campus = &campuses[0];
    let t = Instant::now();
    let list = crate::students::query_students(&conn, campus, &Default::default()).unwrap();
    note("Students list (one campus)", t, format!("{} rows", list.len()));
    let t = Instant::now();
    let found = crate::students::query_students(&conn, campus, &crate::students::StudentFilter { search: "Khan".into(), ..Default::default() }).unwrap();
    note("Search students", t, format!("{} found", found.len()));
    let t = Instant::now();
    let month = query_invoices(&conn, &InvoiceFilter { period: "2026-11".into(), campus_id: campus.clone(), ..Default::default() }).unwrap();
    note("Fee vouchers of one month", t, format!("{} rows", month.len()));
    let t = Instant::now();
    let unpaid = query_invoices(&conn, &InvoiceFilter { status: "unpaid".into(), campus_id: campus.clone(), ..Default::default() }).unwrap();
    note("All unpaid vouchers", t, format!("{} rows", unpaid.len()));
    let one = &list[list.len() / 2].student.id;
    let t = Instant::now();
    let info = collect_info_inner(&conn, one).unwrap();
    note("Open Collect fee for one student", t, format!("{} open vouchers", info.open_invoices.len()));
    let t = Instant::now();
    let acct = crate::billing::student_account_inner(&conn, one).unwrap();
    note("Student account statement", t, format!("{} lines", acct.ledger.len()));
    let t = Instant::now();
    let pays = crate::payments::query_payments(&conn, &crate::payments::PaymentFilter { campus_id: campus.clone(), from: "2026-12-01".into(), to: "2026-12-31".into(), ..Default::default() }).unwrap();
    note("Payments of one month", t, format!("{} rows", pays.len()));
    let t = Instant::now();
    let calcs = ledger::invoice_calcs(&conn, None).unwrap();
    let bal = ledger::balances(&conn).unwrap();
    note("Whole-school balances (dashboard, defaulters)", t, format!("{} vouchers, {} students", calcs.len(), bal.len()));
    let ids: Vec<String> = month.iter().take(500).map(|i| i.calc.id.clone()).collect();
    let t = Instant::now();
    let mut docs = 0;
    for id in &ids {
        let inv = conn.query_row("SELECT student_id FROM invoices WHERE id = ?1", [id], |r| r.get::<_, String>(0)).unwrap();
        let _ = query_invoices(&conn, &InvoiceFilter { student_id: inv, ..Default::default() }).unwrap();
        docs += 1;
    }
    note("Prepare 500 challans (voucher data)", t, format!("{docs} challans"));

    // 5. Saving online: size of what is uploaded, and merging two computers
    let t = Instant::now();
    let snap = dir.join("snapshot.db");
    snapshot(&conn, &snap);
    let raw = std::fs::read(&snap).unwrap();
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::Write::write_all(&mut enc, &raw).unwrap();
    let gz = enc.finish().unwrap();
    note("Prepare the online copy", t, format!("{:.1} MB records, {:.1} MB uploaded", raw.len() as f64 / 1e6, gz.len() as f64 / 1e6));
    let other = db::open(&dir.join("other.db")).unwrap();
    let t = Instant::now();
    let (_, merged) = merge_into_local(&other, &snap).unwrap();
    note("First download on a new computer (merge)", t, format!("{merged} rows"));
    conn.execute("UPDATE students SET phone = '0300-0000000', updated_at = updated_at + 5 WHERE rowid % 50 = 0", []).unwrap();
    snapshot(&conn, &snap);
    let t = Instant::now();
    let (_, merged) = merge_into_local(&other, &snap).unwrap();
    note("Merge another computer's changes", t, format!("{merged} rows changed"));

    // 6. Everyday saving with change files: only the rows changed since the last upload.
    conn.execute("DELETE FROM pending_changes", []).unwrap();
    let some: Vec<String> = list.iter().take(20).map(|r| r.student.id.clone()).collect();
    for sid in &some {
        collect_inner(
            &conn,
            &CollectInput {
                student_id: sid.clone(),
                amount: 1000,
                date: "2026-12-20".into(),
                method: "cash".into(),
                reference: String::new(),
                note: String::new(),
                discount: 0,
                discount_reason: String::new(),
                fine: 0,
                fine_invoice_ids: vec![],
                bank_account_id: String::new(),
                proof: None,
            },
            "admin",
        )
        .unwrap();
    }
    let t = Instant::now();
    let (pack, rows) = crate::sync::build_pack(&conn, db::change_seq(&conn).unwrap()).unwrap();
    note("Change file for 20 payments", t, format!("{rows} rows, {:.1} KB uploaded", pack.len() as f64 / 1024.0));
    let t = Instant::now();
    let applied = crate::sync::apply_pack(&other, &pack).unwrap();
    note("Apply that change file on another computer", t, format!("{applied} rows"));

    println!("\nTotals: {students} students, {invoices} vouchers, {items} voucher lines, {payments} payments");
    let _ = report;
}

/// Loads the dummy setup file with its payment history and checks every figure the app shows
/// against what the file says should be true (`expected.csv` and `expected-totals.csv`, written
/// next to it by `cargo run --example make_setup_file`). Run with:
///   $env:FMS_STRESS_FILE = "...\SmartSchoolFees-Setup.xlsx"; cargo test --release --lib audit -- --ignored --nocapture
#[test]
#[ignore]
fn audit_setup_file_history() {
    use crate::ledger::Scope;
    use std::collections::{BTreeMap, HashMap};
    use std::time::Instant;

    #[derive(Default)]
    struct Audit {
        rows: BTreeMap<String, (usize, usize)>,
        failures: Vec<String>,
    }
    impl Audit {
        fn check(&mut self, area: &str, ok: bool, detail: impl FnOnce() -> String) {
            let e = self.rows.entry(area.to_string()).or_default();
            e.0 += 1;
            if !ok {
                e.1 += 1;
                if self.failures.len() < 40 {
                    self.failures.push(format!("{area}: {}", detail()));
                }
            }
        }
    }
    let mut a = Audit::default();

    let file = std::env::var("FMS_STRESS_FILE").expect("set FMS_STRESS_FILE to the setup file");
    let folder = Path::new(&file).parent().unwrap().to_path_buf();
    let dir = tmpdir();
    let mut conn = db::open(&dir.join("audit.db")).unwrap();

    // ---- load
    let summary = crate::setup_file::inspect_setup_file_sync(&file).unwrap();
    for w in &summary.warnings {
        println!("file warning: {w}");
    }
    a.check("Setup file has no errors", summary.errors.is_empty(), || summary.errors.join(" "));
    let t = Instant::now();
    let tx = conn.transaction().unwrap();
    let (_, loaded) = crate::setup_file::import_into(&tx, &file, "admin", "Administrator").unwrap();
    tx.commit().unwrap();
    println!(
        "Loaded {} students, {} payments, {} expenses, {} staff, vouchers {} in {:.1} s",
        loaded.students,
        loaded.payments,
        loaded.expenses,
        loaded.staff,
        loaded.voucher_months,
        t.elapsed().as_secs_f64()
    );
    a.check("Every payment row was recorded", loaded.warnings.is_empty(), || loaded.warnings.join(" | "));

    let campus_of_code: HashMap<String, String> = {
        let mut st = conn.prepare("SELECT code, id FROM campuses").unwrap();
        let m = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
        m
    };
    struct S {
        id: String,
        campus: String,
        status: String,
        fee_start: String,
        class_id: String,
    }
    let students: HashMap<(String, String), S> = {
        let mut st = conn.prepare("SELECT id, campus_id, admission_no, status, fee_start, class_id FROM students WHERE deleted = 0").unwrap();
        let m = st
            .query_map([], |r| {
                Ok((
                    (r.get::<_, String>(1)?, r.get::<_, String>(2)?),
                    S { id: r.get(0)?, campus: r.get(1)?, status: r.get(3)?, fee_start: r.get(4)?, class_id: r.get(5)? },
                ))
            })
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        m
    };

    // ---- expected answers
    struct E {
        campus: String,
        adm: String,
        kind: String,
        vouchers: usize,
        billed: i64,
        paid: i64,
        balance: i64,
    }
    let expected: Vec<E> = std::fs::read_to_string(folder.join("expected.csv"))
        .expect("expected.csv next to the setup file")
        .lines()
        .skip(1)
        .map(|l| {
            let f: Vec<&str> = l.split(',').collect();
            E {
                campus: campus_of_code[f[0]].clone(),
                adm: f[1].into(),
                kind: f[3].into(),
                vouchers: f[4].parse().unwrap(),
                billed: f[5].parse::<i64>().unwrap() * 100,
                paid: f[6].parse::<i64>().unwrap() * 100,
                balance: f[7].parse::<i64>().unwrap() * 100,
            }
        })
        .collect();
    a.check("Every student was loaded", expected.len() == students.len(), || format!("{} expected, {} loaded", expected.len(), students.len()));

    let calcs = ledger::invoice_calcs_in(&conn, Scope::All).unwrap();
    let mut by_student: HashMap<&str, Vec<&ledger::InvoiceCalc>> = HashMap::new();
    for c in &calcs {
        by_student.entry(c.student_id.as_str()).or_default().push(c);
    }
    let balances = ledger::balances_in(&conn, Scope::All).unwrap();
    let voided: HashMap<String, i64> = {
        let mut st = conn.prepare("SELECT student_id, COUNT(*) FROM payments WHERE voided = 1 GROUP BY student_id").unwrap();
        let m = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
        m
    };

    // ---- each student
    let t = Instant::now();
    let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
    for e in &expected {
        let s = &students[&(e.campus.clone(), e.adm.clone())];
        *kinds.entry(e.kind.clone()).or_default() += 1;
        let who = || format!("{} ({})", e.adm, e.kind);
        let inv = by_student.get(s.id.as_str()).cloned().unwrap_or_default();
        let (billed, paid) = balances.get(&s.id).copied().unwrap_or((0, 0));

        a.check("Vouchers made from each student's fee start month", inv.len() == e.vouchers, || format!("{}: {} vouchers, expected {}", who(), inv.len(), e.vouchers));
        a.check("No voucher before the fee start month", inv.iter().all(|c| c.period >= s.fee_start), || who());
        a.check("No vouchers for students who left or passed out", s.status == "active" || inv.is_empty(), || who());
        a.check("Amount billed (fees, concessions, dues, fines, discounts)", billed == e.billed, || format!("{}: billed {} expected {}", who(), billed, e.billed));
        a.check("Amount paid (cancelled receipts left out)", paid == e.paid, || format!("{}: paid {} expected {}", who(), paid, e.paid));
        a.check("Balance", billed - paid == e.balance, || format!("{}: balance {} expected {}", who(), billed - paid, e.balance));

        // Payments go to the oldest fee first.
        let positive: i64 = inv.iter().map(|c| c.total.max(0)).sum();
        let allocated: i64 = inv.iter().map(|c| c.paid).sum();
        let mut seen_open = false;
        let mut fifo = true;
        for c in &inv {
            if c.total > 0 && seen_open && c.paid > 0 {
                fifo = false;
            }
            if c.balance > 0 {
                seen_open = true;
            }
        }
        a.check("Oldest fee paid first", fifo && allocated == paid.min(positive), || format!("{}: allocated {allocated} of {paid}", who()));

        let all_paid = inv.iter().all(|c| c.status == "paid");
        let unpaid: Vec<&&ledger::InvoiceCalc> = inv.iter().filter(|c| c.status != "paid").collect();
        match e.kind.as_str() {
            "up to date" | "discount" | "paid at once" | "cancelled receipt" => {
                a.check("Fully paid students show nothing due", all_paid && billed == paid, || who());
            }
            "missed November" => {
                let ok = unpaid.len() == 1 && unpaid[0].period == "2026-11" && unpaid[0].status == "unpaid" && unpaid[0].overdue;
                a.check("Students who missed November owe only November", ok, || format!("{}: {} open", who(), unpaid.len()));
            }
            "part paid" => a.check("Part paid students show a partial or unpaid fee", billed > paid && !unpaid.is_empty(), || who()),
            "behind" => a.check("Students behind show overdue fees", billed > paid && unpaid.iter().any(|c| c.overdue), || who()),
            "advance" | "paid extra" => a.check("Advance payments show as credit", all_paid && paid > billed, || who()),
            "nothing to pay" => a.check("Full scholarship vouchers count as paid", all_paid && billed == 0, || who()),
            "no vouchers" => a.check("No vouchers when not billed", inv.is_empty(), || who()),
            _ => {}
        }
        if e.kind == "cancelled receipt" {
            a.check("Cancelled receipts kept and marked", voided.get(&s.id) == Some(&1), || who());
        }
    }
    println!("Checked {} students in {:.1} s", expected.len(), t.elapsed().as_secs_f64());

    // ---- late fine suggestion on the Collect fee screen
    let today = db::today();
    for e in expected.iter().filter(|e| e.kind == "missed November" || e.kind == "up to date").take(400) {
        let s = &students[&(e.campus.clone(), e.adm.clone())];
        let info = collect_info_inner(&conn, &s.id).unwrap();
        if e.kind == "up to date" {
            a.check("No fine suggested when nothing is due", info.suggested_fine == 0 && info.open_invoices.is_empty(), || e.adm.clone());
        } else if today.as_str() > "2026-11-10" {
            a.check("Late fine suggested for an overdue fee", info.suggested_fine == 30000, || format!("{}: {}", e.adm, info.suggested_fine));
            a.check("Collect fee shows the right balance", info.balance == e.balance, || e.adm.clone());
        }
    }

    // ---- campus totals
    let totals: Vec<Vec<String>> = std::fs::read_to_string(folder.join("expected-totals.csv"))
        .unwrap()
        .lines()
        .skip(1)
        .map(|l| l.split(',').map(String::from).collect())
        .collect();
    let one = |sql: &str, campus: &str| -> i64 { conn.query_row(sql, [campus], |r| r.get::<_, Option<i64>>(0)).unwrap().unwrap_or(0) };
    for t in &totals {
        let campus = &campus_of_code[&t[0]];
        let n = |i: usize| t[i].parse::<i64>().unwrap();
        let checks = [
            ("Receipts recorded", one("SELECT COUNT(*) FROM payments WHERE campus_id = ?1", campus), n(1)),
            ("Cancelled receipts", one("SELECT COUNT(*) FROM payments WHERE campus_id = ?1 AND voided = 1", campus), n(2)),
            ("Money collected", one("SELECT SUM(amount) FROM payments WHERE campus_id = ?1 AND voided = 0", campus), n(3) * 100),
            (
                "Late fines charged",
                one("SELECT SUM(ii.amount) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.campus_id = ?1 AND ii.kind = 'fine'", campus),
                n(4) * 100,
            ),
            (
                "Discounts given at payment",
                -one(
                    "SELECT SUM(ii.amount) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.campus_id = ?1 AND ii.kind = 'discount' AND ii.description LIKE 'Discount%'",
                    campus,
                ),
                n(5) * 100,
            ),
            (
                "Bank payments linked to this campus's account",
                one(
                    "SELECT COUNT(*) FROM payments p JOIN bank_accounts b ON b.id = p.bank_account_id AND b.campus_id = p.campus_id WHERE p.campus_id = ?1 AND p.voided = 0",
                    campus,
                ),
                n(6),
            ),
            ("Expenses recorded", one("SELECT COUNT(*) FROM expenses WHERE campus_id = ?1", campus), n(7)),
            ("Expense total", one("SELECT SUM(amount) FROM expenses WHERE campus_id = ?1", campus), n(8) * 100),
        ];
        for (what, got, want) in checks {
            a.check(what, got == want, || format!("{}: {got} expected {want}", t[0]));
        }
        a.check(
            "Receipt numbers are unique",
            one("SELECT COUNT(*) - COUNT(DISTINCT receipt_no) FROM payments WHERE campus_id = ?1", campus) == 0,
            || t[0].clone(),
        );
        a.check(
            "Receipt numbers start with the campus code",
            one(&format!("SELECT COUNT(*) FROM payments WHERE campus_id = ?1 AND receipt_no NOT LIKE '{}-%'", t[0]), campus) == 0,
            || t[0].clone(),
        );
        a.check(
            "Every cancelled receipt has a reason",
            one("SELECT COUNT(*) FROM payments WHERE campus_id = ?1 AND voided = 1 AND void_reason = ''", campus) == 0,
            || t[0].clone(),
        );

        // Dashboard, class summary and defaulters list
        let mine: Vec<&E> = expected.iter().filter(|e| &e.campus == campus).collect();
        let want_out: i64 = mine.iter().filter(|e| e.balance > 0).map(|e| e.balance).sum();
        let want_adv: i64 = mine.iter().filter(|e| e.balance < 0).map(|e| -e.balance).sum();
        let want_def = mine.iter().filter(|e| e.balance > 0).count() as i64;
        let d = crate::reports::dashboard_inner(&conn, campus).unwrap();
        a.check("Dashboard: money due", d.outstanding == want_out, || format!("{}: {} expected {want_out}", t[0], d.outstanding));
        a.check("Dashboard: paid in advance", d.advance == want_adv, || format!("{}: {} expected {want_adv}", t[0], d.advance));
        a.check("Dashboard: students with dues", d.defaulters == want_def, || format!("{}: {} expected {want_def}", t[0], d.defaulters));
        let active = mine.iter().filter(|e| students[&(e.campus.clone(), e.adm.clone())].status == "active").count() as i64;
        a.check("Dashboard: studying students", d.active_students == active, || format!("{}: {}", t[0], d.active_students));
        if &today[..7] == "2026-11" {
            let nov = one("SELECT SUM(amount) FROM payments WHERE campus_id = ?1 AND voided = 0 AND date LIKE '2026-11-%'", campus);
            a.check("Dashboard: collected this month", d.month_collection == nov, || t[0].clone());
            let nov_exp = one("SELECT SUM(amount) FROM expenses WHERE campus_id = ?1 AND date LIKE '2026-11-%'", campus);
            a.check("Dashboard: spent this month", d.month_expenses == nov_exp, || t[0].clone());
        }
        let classes = crate::reports::class_summary(&conn, campus).unwrap();
        a.check(
            "Class report adds up to the dashboard",
            classes.iter().map(|c| c.outstanding).sum::<i64>() == d.outstanding && classes.iter().map(|c| c.defaulters).sum::<i64>() == d.defaulters,
            || t[0].clone(),
        );
        let list = crate::reports::defaulters_inner(&conn, campus, &Default::default()).unwrap();
        a.check("Defaulters list: every student who owes", list.len() as i64 == want_def, || format!("{}: {} expected {want_def}", t[0], list.len()));
        let by_adm: HashMap<&str, &crate::reports::DefaulterRow> = list.iter().map(|r| (r.admission_no.as_str(), r)).collect();
        for e in mine.iter().filter(|e| e.kind == "missed November") {
            let ok = by_adm.get(e.adm.as_str()).map(|r| r.unpaid_months == "Nov 2026" && r.unpaid_vouchers == 1 && r.balance == e.balance);
            a.check("Defaulters list: unpaid months shown", ok == Some(true), || e.adm.clone());
        }
    }

    // ---- staff accounts
    let user = |name: &str| -> (String, i64, String) {
        conn.query_row("SELECT role, active, campus_id FROM users WHERE username = ?1", [name], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    };
    a.check("Staff: accountant tied to one campus", user("acc.jam") == ("accountant".into(), 1, campus_of_code["JAM"].clone()), || format!("{:?}", user("acc.jam")));
    a.check("Staff: administrator sees all campuses", user("ceo") == ("admin".into(), 1, String::new()), || format!("{:?}", user("ceo")));
    a.check("Staff: view only account", user("auditor").0 == "viewer", || format!("{:?}", user("auditor")));
    a.check("Staff: account without a password is switched off", user("clerk.old").1 == 0, || format!("{:?}", user("clerk.old")));
    let by_clerk = one("SELECT COUNT(*) FROM payments p JOIN users u ON u.id = p.received_by WHERE u.username = ?1", "clerk.old");
    a.check("Staff: old receipts keep who received them", by_clerk > 0, || "none".into());

    // ---- a year of vouchers on top of the history, twice
    for code in ["JAM", "SEC"] {
        let campus = &campus_of_code[code];
        let input = GenerateInput {
            period: "2026-08".into(),
            months: 12,
            class_ids: vec![],
            student_ids: vec![],
            issue_date: "2026-08-01".into(),
            due_date: "2026-08-10".into(),
            due_day: 10,
            note: String::new(),
            dry_run: false,
        };
        let had = one("SELECT COUNT(*) FROM invoices WHERE campus_id = ?1 AND deleted = 0", campus);
        let t = Instant::now();
        conn.execute_batch("BEGIN").unwrap();
        let r1 = generate_inner(&conn, &input, "admin", campus).unwrap();
        conn.execute_batch("COMMIT").unwrap();
        let ms = t.elapsed().as_millis();
        let r2 = generate_inner(&conn, &input, "admin", campus).unwrap();
        a.check("Year of vouchers keeps the months already made", r1.skipped_existing == had, || format!("{code}: skipped {} had {had}", r1.skipped_existing));
        a.check("Making the same months again adds nothing", r2.created == 0, || format!("{code}: {}", r2.created));
        println!("{code}: {} more vouchers (December to July) in {ms} ms", r1.created);
    }

    // ---- promotion: old and new students keep their own fee, both get the increase
    let jam = campus_of_code["JAM"].clone();
    let class_id = |name: &str| -> String {
        conn.query_row("SELECT id FROM classes WHERE campus_id = ?1 AND name = ?2", params![jam, name], |r| r.get(0)).unwrap()
    };
    let (c3, c4) = (class_id("Class 3"), class_id("Class 4"));
    let tuition: String = conn.query_row("SELECT id FROM fee_heads WHERE campus_id = ?1 AND name = 'Tuition Fee'", [&jam], |r| r.get(0)).unwrap();
    let own_tuition = |sid: &str| -> i64 {
        conn.query_row("SELECT amount FROM student_fees WHERE student_id = ?1 AND fee_head_id = ?2 AND deleted = 0", params![sid, tuition], |r| r.get(0))
            .unwrap_or(0)
    };
    let mut in_c3: Vec<&S> = students.values().filter(|s| s.campus == jam && s.class_id == c3 && s.status == "active").collect();
    in_c3.sort_by(|x, y| x.id.cmp(&y.id));
    let before: HashMap<String, i64> = in_c3.iter().map(|s| (s.id.clone(), own_tuition(&s.id))).collect();
    let distinct: std::collections::BTreeSet<i64> = before.values().copied().collect();
    a.check("Old and new students in one class pay different fees", distinct.len() > 1, || format!("{distinct:?}"));
    let kept: Vec<String> = in_c3.iter().take(3).map(|s| s.id.clone()).collect();
    let input = crate::fees::PromotionInput {
        moves: in_c3
            .iter()
            .map(|s| crate::fees::PromotionMove {
                student_id: s.id.clone(),
                action: if kept.contains(&s.id) { "keep".into() } else { "promote".into() },
                to_class_id: c4.clone(),
                to_section: "A".into(),
            })
            .collect(),
        increments: vec![crate::fees::FeeIncrement { from_class_id: c3.clone(), fee_head_id: tuition.clone(), amount: 20000 }],
        increase_kept_back: false,
        new_session: "2027-28".into(),
    };
    let res = crate::fees::promote_inner(&conn, &input, &jam).unwrap();
    a.check("Promotion: everyone moves up except the ones kept back", res.promoted == in_c3.len() as i64 - 3 && res.kept_back == 3, || format!("{res:?}"));
    for s in &in_c3 {
        let now = own_tuition(&s.id);
        let want = if kept.contains(&s.id) || before[&s.id] == 0 { before[&s.id] } else { before[&s.id] + 20000 };
        a.check("Promotion: increase added to each student's own fee", now == want, || format!("{}: {} -> {now}", s.id, before[&s.id]));
    }
    if let Some(s) = in_c3.iter().find(|s| !kept.contains(&s.id) && before[&s.id] > 0) {
        let r = generate_inner(
            &conn,
            &GenerateInput {
                period: "2027-08".into(),
                months: 1,
                class_ids: vec![],
                student_ids: vec![s.id.clone()],
                issue_date: "2027-08-01".into(),
                due_date: "2027-08-10".into(),
                due_day: 10,
                note: String::new(),
                dry_run: false,
            },
            "admin",
            &jam,
        )
        .unwrap();
        let line: i64 = conn
            .query_row(
                "SELECT amount FROM invoice_items WHERE invoice_id = ?1 AND fee_head_id = ?2 AND kind = 'fee'",
                params![r.invoice_ids[0], tuition],
                |r| r.get(0),
            )
            .unwrap();
        a.check("Promotion: next voucher uses the raised fee", line == before[&s.id] + 20000, || format!("{line}"));
    }

    // ---- another computer: first download, then a change file
    let snap = dir.join("audit-copy.db");
    let t = Instant::now();
    snapshot(&conn, &snap);
    let other = db::open(&dir.join("other.db")).unwrap();
    merge_into_local(&other, &snap).unwrap();
    println!("Copied to a second computer in {:.1} s", t.elapsed().as_secs_f64());
    let same = ledger::balances_in(&other, Scope::All).unwrap() == ledger::balances_in(&conn, Scope::All).unwrap();
    a.check("Second computer shows the same balances", same, || "differs".into());
    conn.execute("DELETE FROM pending_changes", []).unwrap();
    let some: Vec<String> = in_c3.iter().take(5).map(|s| s.id.clone()).collect();
    for sid in &some {
        collect_inner(
            &conn,
            &CollectInput {
                student_id: sid.clone(),
                amount: 150000,
                date: today.clone(),
                method: "bank".into(),
                reference: "FT-AUDIT".into(),
                note: String::new(),
                discount: 0,
                discount_reason: String::new(),
                fine: 0,
                fine_invoice_ids: vec![],
                bank_account_id: String::new(),
                proof: None,
            },
            "admin",
        )
        .unwrap();
    }
    let (pack, rows) = crate::sync::build_pack(&conn, db::change_seq(&conn).unwrap()).unwrap();
    crate::sync::apply_pack(&other, &pack).unwrap();
    let same = ledger::balances_in(&other, Scope::All).unwrap() == ledger::balances_in(&conn, Scope::All).unwrap();
    a.check("Change file brings the second computer up to date", same, || format!("{rows} rows"));

    // ---- report
    println!("\nKinds of students in the file:");
    for (k, n) in &kinds {
        println!("  {k:<20} {n}");
    }
    println!("\n{:<62} {:>8} {:>8}", "Check", "Checked", "Wrong");
    for (area, (n, bad)) in &a.rows {
        println!("{:<62} {:>8} {:>8}", area, n, bad);
    }
    for f in &a.failures {
        println!("FAIL {f}");
    }
    assert!(a.failures.is_empty(), "{} check(s) failed", a.rows.values().map(|r| r.1).sum::<usize>());
}

#[test]
fn bank_payment_keeps_its_account() {
    let dir = tmpdir();
    let conn = db::open(&dir.join("a.db")).unwrap();
    let s = seed(&conn);
    gen(&conn, "2026-11", "2026-11-10");
    let account = crate::bank::insert_account(
        &conn,
        &crate::bank::BankAccount {
            campus_id: s.campus_id.clone(),
            bank_name: "Meezan Bank".into(),
            account_title: "The Smart School Jamshoro (sample)".into(),
            account_number: "0101-0000000001".into(),
            active: true,
            ..Default::default()
        },
        now_ms(),
    )
    .unwrap();
    let pid = collect_inner(
        &conn,
        &CollectInput {
            student_id: s.student_id.clone(),
            amount: 250000,
            date: "2026-11-12".into(),
            method: "bank".into(),
            reference: "FT5942859575".into(),
            note: String::new(),
            discount: 0,
            discount_reason: String::new(),
            fine: 0,
            fine_invoice_ids: vec![],
            bank_account_id: account.clone(),
            proof: None,
        },
        "tester",
    )
    .unwrap()
    .unwrap();
    let row = &crate::payments::query_payments(&conn, &crate::payments::PaymentFilter { id: pid, ..Default::default() }).unwrap()[0];
    assert_eq!(row.bank_account_id, account);
    assert!(row.bank_label.contains("Meezan Bank") && row.bank_label.contains("0101-0000000001"), "{}", row.bank_label);
    assert_eq!(row.reference, "FT5942859575");
    let inv = query_invoices(&conn, &InvoiceFilter { student_id: s.student_id.clone(), ..Default::default() }).unwrap();
    assert_eq!(inv[0].calc.status, "paid");
}

// ---------------------------------------------------------------- online records (GitHub)

#[test]
fn repository_names_are_understood() {
    use crate::github::normalize_repo;
    assert_eq!(normalize_repo("school-account/Fee-Records").as_deref(), Some("school-account/Fee-Records"));
    assert_eq!(normalize_repo("https://github.com/a/b.git").as_deref(), Some("a/b"));
    assert_eq!(normalize_repo(" github.com/a/b/ ").as_deref(), Some("a/b"));
    assert!(normalize_repo("just-a-name").is_none());
    assert!(normalize_repo("a/b/c").is_none());
    assert!(normalize_repo("a b/c").is_none());
}

#[test]
fn a_changed_token_is_kept_by_windows_replaced_completely_and_removed() {
    use crate::github::{forget_in, save_in, saved_in, CloudLink};
    let user = format!("github-connection-test-{}", new_id());
    let first = CloudLink { repo: "owner/name".into(), token: "github_pat_TEST000000000000000000000000".into() };
    save_in(&user, &first).unwrap();
    assert_eq!(saved_in(&user), Some(first.clone()));
    assert_eq!(first.token_hint(), "ends with 0000");
    // Changing it replaces both the repository and the token.
    let second = CloudLink { repo: "owner/other".into(), token: "github_pat_TEST111111111111111111111111".into() };
    save_in(&user, &second).unwrap();
    assert_eq!(saved_in(&user), Some(second));
    // What the uninstaller does.
    forget_in(&user);
    assert_eq!(saved_in(&user), None);
}

async fn sync_copy_id(gh: &crate::github::GitHub, path: &str) -> u64 {
    gh.get_file(path)
        .await
        .ok()
        .flatten()
        .and_then(|(b, _)| serde_json::from_slice::<crate::sync::RemoteState>(&b).ok())
        .map(|r| r.copy_asset_id)
        .unwrap_or(0)
}

/// Two computers working through the real repository, in a separate test area that is removed
/// afterwards. Run with:
///   $env:FMS_GITHUB_TEST_REPO = "owner/name"; $env:FMS_GITHUB_TEST_TOKEN_FILE = "...\token.txt"
///   $env:FMS_STRESS_FILE = "...\SmartSchoolFees-Setup.xlsx"
///   cargo test --release --lib online -- --ignored --nocapture --test-threads 1
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore]
async fn online_records_two_computers_live() {
    use crate::github::{CloudLink, GitHub, Put};
    use crate::state::{AppState, SessionUser};
    use crate::sync::{self, Space, SyncShared};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    let repo = std::env::var("FMS_GITHUB_TEST_REPO").expect("FMS_GITHUB_TEST_REPO");
    let token = std::fs::read_to_string(std::env::var("FMS_GITHUB_TEST_TOKEN_FILE").expect("FMS_GITHUB_TEST_TOKEN_FILE")).unwrap().trim().to_string();
    let file = std::env::var("FMS_STRESS_FILE").expect("FMS_STRESS_FILE");
    let link = CloudLink { repo, token };
    let run_id = format!("test-{}", &new_id().replace('-', "")[..8]);
    let space = Space::named(&run_id);
    let gh = GitHub::new(&link).unwrap();
    println!("Test area: {run_id}");

    let computer = |name: &str| -> AppState {
        let dir = tmpdir().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        AppState {
            db: Mutex::new(db::open(&dir.join("fee-data.db")).unwrap()),
            session: Mutex::new(None),
            data_dir: dir,
            sync: Arc::new(SyncShared::with_space(true, space.clone(), Some(link.clone()))),
            reset_ok: Mutex::new(None),
            recovery: Mutex::new(None),
        }
    };
    let balances = |s: &AppState| ledger::balances_in(&s.conn(), ledger::Scope::All).unwrap();
    let rows = |s: &AppState, sql: &str| -> i64 { s.conn().query_row(sql, [], |r| r.get(0)).unwrap() };
    let pay = |s: &AppState, sid: &str, amount: i64| -> String {
        collect_inner(
            &s.conn(),
            &CollectInput {
                student_id: sid.into(),
                amount,
                date: db::today(),
                method: "bank".into(),
                reference: "FT-TEST".into(),
                note: String::new(),
                discount: 0,
                discount_reason: String::new(),
                fine: 0,
                fine_invoice_ids: vec![],
                bank_account_id: String::new(),
                proof: None,
            },
            "admin",
        )
        .unwrap()
        .unwrap()
    };
    let mut report: Vec<(String, bool, String)> = Vec::new();
    let mut check = |what: &str, ok: bool, detail: String| {
        println!("{} {what}{}", if ok { "ok  " } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") });
        report.push((what.into(), ok, detail));
    };

    let outcome: Result<(), String> = async {
        // Wrong token / missing repository give clear messages.
        let bad = GitHub::new(&CloudLink { repo: link.repo.clone(), token: "github_pat_wrong000000000000000000000".into() }).unwrap();
        let e = bad.repo_info().await.err().map(|e| e.to_string()).unwrap_or_default();
        check("A wrong token is refused with a clear message", e.starts_with("CLOUD_AUTH"), e.chars().take(60).collect());
        let missing = GitHub::new(&CloudLink { repo: "nobody-here-123/no-repo".into(), token: link.token.clone() }).unwrap();
        let e = missing.repo_info().await.err().map(|e| e.to_string()).unwrap_or_default();
        check("A missing repository is reported", e.starts_with("CLOUD_MISSING"), String::new());

        // Put the setup file in the test area, as the school would upload it.
        let setup_bytes = std::fs::read(&file).unwrap();
        let setup_path = format!("tests/{run_id}/{}", crate::setup_file::SETUP_FILE_NAME);
        let up = gh.put_file(&setup_path, &setup_bytes, None, "Test: setup file").await.map_err(|e| e.to_string())?;
        check("Setup file uploaded to the repository", matches!(up, Put::Saved), String::new());

        // ---- Computer A: first start, connects, finds the setup file, loads it.
        let a = computer("a");
        let r = sync::connect_inner(&a).await.map_err(|e| e.to_string())?;
        check("Computer A connects (private repository, token can save)", !r.remote_found && !r.adopted, r.repo.clone());
        let found = sync::find_setup_inner(&a).await.map_err(|e| e.to_string())?;
        // The real file may also exist elsewhere in the repository; use the test one.
        let path = match found {
            Some(f) if f.path == setup_path => f.path,
            _ => setup_path.clone(),
        };
        let local = sync::fetch_setup_inner(&a, &path).await.map_err(|e| e.to_string())?;
        check("Setup file found and downloaded", std::fs::metadata(&local).map(|m| m.len() as usize).unwrap_or(0) == setup_bytes.len(), path.clone());
        {
            let mut conn = a.conn();
            let tx = conn.transaction().unwrap();
            crate::setup_file::import_into(&tx, &local, "admin", "Administrator").unwrap();
            tx.commit().unwrap();
        }
        let t = Instant::now();
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        let first_upload = t.elapsed();
        let state_file = gh.get_file(&space.state_path).await.map_err(|e| e.to_string())?;
        check("First save: full copy and pointer file are online", state_file.is_some(), format!("{:.1} s", first_upload.as_secs_f64()));
        let copies = sync::list_backups_inner(&a).await.map_err(|e| e.to_string())?;
        let recent: Vec<_> = copies.iter().filter(|c| c.kind == "recent").collect();
        let daily: Vec<_> = copies.iter().filter(|c| c.kind == "daily").collect();
        check(
            "Two tiers online: a recent copy and today's daily copy",
            recent.len() == 1 && daily.len() == 1,
            format!("recent {}, daily {}, copy {:.1} MB", recent.len(), daily.len(), recent.first().map(|c| c.size as f64 / 1e6).unwrap_or(0.0)),
        );

        // ---- Computer B: first start, gets everything.
        let b = computer("b");
        let t = Instant::now();
        let r = sync::connect_inner(&b).await.map_err(|e| e.to_string())?;
        check("Computer B brings in the school's records", r.adopted, format!("{:.1} s", t.elapsed().as_secs_f64()));
        check("B shows the same balances as A", balances(&a) == balances(&b), String::new());
        check(
            "B has the same students and payments",
            rows(&a, "SELECT COUNT(*) FROM students") == rows(&b, "SELECT COUNT(*) FROM students")
                && rows(&a, "SELECT COUNT(*) FROM payments") == rows(&b, "SELECT COUNT(*) FROM payments"),
            format!("{} students", rows(&b, "SELECT COUNT(*) FROM students")),
        );

        // ---- Everyday work: A collects fees, B receives them as a small change file.
        let students: Vec<String> = {
            let conn = a.conn();
            let mut st = conn.prepare("SELECT id FROM students WHERE status = 'active' ORDER BY admission_no LIMIT 50").unwrap();
            let v = st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
            v
        };
        for sid in students.iter().take(5) {
            pay(&a, sid, 150000);
        }
        let t = Instant::now();
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        let packs = |list: &Vec<crate::github::Asset>| list.iter().filter(|x| x.name.starts_with("pack-")).count();
        let records = gh.find_release(&space.records_tag).await.map_err(|e| e.to_string())?.unwrap_or(0);
        let assets = gh.list_assets(records).await.map_err(|e| e.to_string())?;
        check("A sends 5 payments as one small change file", packs(&assets) == 1, format!("{:.1} s", t.elapsed().as_secs_f64()));
        let changed = sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        check("B receives them", changed && balances(&a) == balances(&b), String::new());

        // ---- Both computers work at the same time, also on the same student.
        pay(&a, &students[10], 100000);
        pay(&b, &students[11], 200000);
        let now = db::now_ms();
        a.conn().execute("UPDATE students SET phone = '0300-1111111', updated_at = ?1 WHERE id = ?2", params![now, students[12]]).unwrap();
        b.conn().execute("UPDATE students SET phone = '0300-2222222', updated_at = ?1 WHERE id = ?2", params![now + 5000, students[12]]).unwrap();
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        let phone = |s: &AppState| -> String { s.conn().query_row("SELECT phone FROM students WHERE id = ?1", [&students[12]], |r| r.get(0)).unwrap() };
        check("Work done on both computers at once ends up on both", balances(&a) == balances(&b), String::new());
        check("The later change to the same student wins on both", phone(&a) == "0300-2222222" && phone(&b) == "0300-2222222", phone(&a));

        // ---- Working without internet: nothing is lost, it is sent later.
        pay(&a, &students[13], 120000);
        std::env::set_var("HTTPS_PROXY", "http://127.0.0.1:9");
        let offline = sync::sync_once(&a).await;
        std::env::remove_var("HTTPS_PROXY");
        let is_offline = matches!(&offline, Err(crate::error::AppError::Http(h)) if h.is_connect() || h.is_request() || h.is_timeout());
        check("Without internet the save waits (no error to the user)", is_offline, offline.err().map(|e| e.to_string()).unwrap_or_default().chars().take(60).collect());
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        check("Once back online, the payment reaches the other computer", balances(&a) == balances(&b), String::new());

        // ---- Payment screenshot: kept online and shown on the other computer.
        let pid = pay(&a, &students[14], 90000);
        let png = base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        )
        .unwrap();
        let proof = crate::attachments::ProofInput { file_name: "transfer.png".into(), data_base64: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png) };
        crate::attachments::save_proof(&a.conn(), &a.data_dir, &pid, &proof, "admin").unwrap();
        sync::sync_once(&a).await.map_err(|e| e.to_string())?; // sends the payment and the screenshot
        sync::sync_once(&a).await.map_err(|e| e.to_string())?; // sends the screenshot's online id
        sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        let remote_id: String = b.conn().query_row("SELECT drive_file_id FROM attachments WHERE payment_id = ?1", [&pid], |r| r.get(0)).unwrap_or_default();
        let got = if remote_id.is_empty() { vec![] } else { sync::download_cloud_file(&b, &remote_id).await.map_err(|e| e.to_string())? };
        check("A screenshot added on A opens on B", got == png, String::new());

        // ---- Tidying up: after 40 change files a new full copy replaces them.
        let copy_before = sync_copy_id(&gh, &space.state_path).await;
        let packs_before = packs(&gh.list_assets(records).await.map_err(|e| e.to_string())?);
        let t = Instant::now();
        for i in 0..41 {
            pay(&a, &students[20 + (i % 25)], 1000 + i as i64);
            sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        }
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        let assets = gh.list_assets(records).await.map_err(|e| e.to_string())?;
        let copies_now = assets.iter().filter(|x| x.name.starts_with("copy-")).count();
        let copy_after = sync_copy_id(&gh, &space.state_path).await;
        // The 41 saves add 41 change files; tidying replaces all of them that existed at that moment
        // with a new full copy, so only the ones saved afterwards remain.
        check(
            "After 40 change files a new full copy replaces them",
            copy_after != copy_before && packs(&assets) < 40 && copies_now == 2,
            format!(
                "{packs_before} change files before, {} after 41 saves, {copies_now} full copies kept, {:.0} s",
                packs(&assets),
                t.elapsed().as_secs_f64()
            ),
        );
        sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        check("B follows the tidied copy", balances(&a) == balances(&b), String::new());
        check("Only one daily copy per day, whichever computer makes it", gh.list_assets(gh.find_release(&space.daily_tag).await.map_err(|e| e.to_string())?.unwrap_or(0)).await.map_err(|e| e.to_string())?.len() == 1, String::new());

        // ---- Two computers saving a full copy at the same moment: GitHub keeps one, nothing is lost.
        let (_, old_sha) = gh.get_file(&space.state_path).await.map_err(|e| e.to_string())?.unwrap();
        a.conn().execute("INSERT INTO sync_meta (key, value) VALUES ('force_push', '1') ON CONFLICT(key) DO UPDATE SET value = '1'", []).unwrap();
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        let stale = gh.put_file(&space.state_path, b"{}", Some(&old_sha), "Test: stale save").await.map_err(|e| e.to_string())?;
        check("A save based on an old pointer is refused", matches!(stale, Put::Conflict), String::new());

        // ---- Restore: A goes back to the previous copy; B follows.
        let me = SessionUser {
            id: "admin".into(),
            username: "admin".into(),
            full_name: "Administrator".into(),
            role: "admin".into(),
            home_campus: String::new(),
            campus_id: "x".into(),
        };
        let before = rows(&a, "SELECT COUNT(*) FROM payments");
        let list = sync::list_backups_inner(&a).await.map_err(|e| e.to_string())?;
        let previous = list.iter().filter(|c| c.kind == "recent").nth(1).ok_or("no previous copy")?;
        let bytes = gh.download_asset(previous.id.parse().unwrap()).await.map_err(|e| e.to_string())?;
        let tmp = a.data_dir.join("restore.db");
        sync::write_db_file(&bytes, &tmp).map_err(|e| e.to_string())?;
        crate::backup::restore_from_path(&a, &tmp, &me, "Online copy").map_err(|e| e.to_string())?;
        sync::sync_once(&a).await.map_err(|e| e.to_string())?;
        sync::sync_once(&b).await.map_err(|e| e.to_string())?;
        let after = rows(&a, "SELECT COUNT(*) FROM payments");
        check("Restoring the previous copy goes back in time", after < before, format!("{before} -> {after} receipts"));
        check("The other computer follows the restore", balances(&a) == balances(&b), String::new());
        Ok(())
    }
    .await;

    // ---- Clean up the test area, whatever happened.
    for tag in [space.records_tag.clone(), space.daily_tag.clone(), format!("{}{}", space.proofs_prefix, chrono::Local::now().format("%Y-%m"))] {
        let _ = gh.delete_release(&tag).await;
    }
    for p in [space.state_path.clone(), format!("tests/{run_id}/{}", crate::setup_file::SETUP_FILE_NAME)] {
        if let Ok(Some((_, sha))) = gh.get_file(&p).await {
            let _ = gh.delete_file(&p, &sha, "Test: clean up").await;
        }
    }
    let leftover = gh.find_release(&space.records_tag).await.ok().flatten().is_some() || gh.get_file(&space.state_path).await.ok().flatten().is_some();
    println!("Test area removed: {}", !leftover);

    if let Err(e) = &outcome {
        println!("STOPPED: {e}");
    }
    let failed: Vec<&(String, bool, String)> = report.iter().filter(|r| !r.1).collect();
    println!("\n{} checks, {} failed", report.len(), failed.len());
    assert!(outcome.is_ok() && failed.is_empty() && !leftover);
}

/// Manual check of the Settings token: saves the test token exactly as "Change access token" does
/// after checking it. Run, then open the app: Settings, Online copy shows "Entered on this computer".
#[test]
#[ignore]
fn save_token_as_if_entered_in_settings() {
    let token = std::fs::read_to_string(std::env::var("FMS_GITHUB_TEST_TOKEN_FILE").unwrap()).unwrap().trim().to_string();
    let link = crate::github::CloudLink { repo: std::env::var("FMS_GITHUB_TEST_REPO").unwrap(), token };
    crate::github::save_in(crate::github::LINK_USER, &link).unwrap();
}
