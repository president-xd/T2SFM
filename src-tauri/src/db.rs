//! Local SQLite database.
//!
//! Design rules that make the online sync safe (see sync.rs):
//! * every synced table has `id TEXT PRIMARY KEY`, `updated_at` (ms) and `deleted` (tombstone);
//! * rows are never hard-deleted, only marked `deleted = 1`;
//! * no UNIQUE or FOREIGN KEY constraints besides `id` (uniqueness is checked in code),
//!   so merging rows from another computer can never fail;
//! * totals and balances are always computed, never stored.

use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

/// Tables that are copied online and merged from other computers.
pub const SYNC_TABLES: &[&str] = &[
    "settings",
    "campuses",
    "users",
    "devices",
    "classes",
    "fee_heads",
    "class_fees",
    "students",
    "concessions",
    "charges",
    "invoices",
    "invoice_items",
    "payments",
    "expenses",
    "activity_log",
    "student_fees",
    "bank_accounts",
    "attachments",
];

const MIGRATIONS: &[&str] = &[
    // v1, initial schema
    r#"
    CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_counter (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL DEFAULT 0, merging INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO sync_counter (id, seq, merging) VALUES (1, 0, 0);

    CREATE TABLE settings (
        id TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE campuses (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', bank_details TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, full_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        campus_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE devices (
        id TEXT PRIMARY KEY, code INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', last_seen INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE classes (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, sections TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE fee_heads (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, frequency TEXT NOT NULL DEFAULT 'monthly',
        months TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE class_fees (
        id TEXT PRIMARY KEY, class_id TEXT NOT NULL, fee_head_id TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE students (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', admission_no TEXT NOT NULL DEFAULT '', roll_no TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL, father_name TEXT NOT NULL DEFAULT '', mother_name TEXT NOT NULL DEFAULT '',
        gender TEXT NOT NULL DEFAULT '', dob TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
        phone2 TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
        class_id TEXT NOT NULL DEFAULT '', section TEXT NOT NULL DEFAULT '', admission_date TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active', family_code TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE concessions (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, fee_head_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'percent', value INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE charges (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, fee_head_id TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL, amount INTEGER NOT NULL, invoice_id TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE invoices (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', number TEXT NOT NULL, student_id TEXT NOT NULL, class_id TEXT NOT NULL DEFAULT '',
        period TEXT NOT NULL, issue_date TEXT NOT NULL, due_date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE invoice_items (
        id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, fee_head_id TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'fee',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE payments (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', receipt_no TEXT NOT NULL, device_code INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0,
        student_id TEXT NOT NULL, date TEXT NOT NULL, amount INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'cash',
        reference TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', received_by TEXT NOT NULL DEFAULT '',
        voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT NOT NULL DEFAULT '', voided_by TEXT NOT NULL DEFAULT '',
        voided_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE expenses (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
        amount INTEGER NOT NULL, method TEXT NOT NULL DEFAULT 'cash', paid_to TEXT NOT NULL DEFAULT '',
        reference TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE TABLE activity_log (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, user_id TEXT NOT NULL DEFAULT '', user_name TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    CREATE INDEX idx_classes_campus ON classes(campus_id);
    CREATE INDEX idx_heads_campus ON fee_heads(campus_id);
    CREATE INDEX idx_students_campus ON students(campus_id);
    CREATE INDEX idx_invoices_campus ON invoices(campus_id);
    CREATE INDEX idx_payments_campus ON payments(campus_id);
    CREATE INDEX idx_expenses_campus ON expenses(campus_id);
    CREATE INDEX idx_students_class ON students(class_id);
    CREATE INDEX idx_class_fees_class ON class_fees(class_id);
    CREATE INDEX idx_concessions_student ON concessions(student_id);
    CREATE INDEX idx_charges_student ON charges(student_id);
    CREATE INDEX idx_invoices_student ON invoices(student_id);
    CREATE INDEX idx_invoices_period ON invoices(period);
    CREATE INDEX idx_items_invoice ON invoice_items(invoice_id);
    CREATE INDEX idx_payments_student ON payments(student_id);
    CREATE INDEX idx_payments_date ON payments(date);
    CREATE INDEX idx_expenses_date ON expenses(date);
    CREATE INDEX idx_activity_at ON activity_log(at);
    "#,
    // v2, personal student fees, fee start month, bank accounts, payment proofs
    r#"
    CREATE TABLE student_fees (
        id TEXT PRIMARY KEY, student_id TEXT NOT NULL, fee_head_id TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX idx_student_fees_student ON student_fees(student_id);

    ALTER TABLE students ADD COLUMN fee_start TEXT NOT NULL DEFAULT '';

    CREATE TABLE bank_accounts (
        id TEXT PRIMARY KEY, campus_id TEXT NOT NULL, bank_name TEXT NOT NULL, account_title TEXT NOT NULL DEFAULT '',
        account_number TEXT NOT NULL, iban TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);

    ALTER TABLE payments ADD COLUMN bank_account_id TEXT NOT NULL DEFAULT '';

    CREATE TABLE attachments (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, file_name TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT 'image/jpeg',
        size INTEGER NOT NULL DEFAULT 0, sha256 TEXT NOT NULL DEFAULT '', drive_file_id TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX idx_attachments_payment ON attachments(payment_id);

    -- Students admitted before personal fees existed keep paying what their class charged at the time.
    -- (Deterministic ids and timestamps so every computer produces identical rows.)
    INSERT OR IGNORE INTO student_fees (id, student_id, fee_head_id, amount, created_at, updated_at)
        SELECT s.id || ':' || cf.fee_head_id, s.id, cf.fee_head_id, cf.amount, 1, 1
        FROM students s
        JOIN class_fees cf ON cf.class_id = s.class_id AND cf.deleted = 0 AND cf.amount > 0
        JOIN fee_heads h ON h.id = cf.fee_head_id AND h.deleted = 0 AND h.frequency = 'monthly'
        WHERE s.deleted = 0;
    UPDATE students SET fee_start = substr(admission_date, 1, 7) WHERE fee_start = '' AND length(admission_date) >= 7;
    "#,
];

/// Latest schema version this build understands.
pub fn schema_version() -> i64 {
    MIGRATIONS.len() as i64
}

pub fn open(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    // 64 MB of page cache keeps a whole school in memory, so large saves (a year of vouchers) stay fast.
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = OFF; PRAGMA cache_size = -65536;")?;
    migrate(&conn)?;
    Ok(conn)
}

/// Bring a database (local, or one downloaded from the online records) up to the current schema.
pub fn migrate(conn: &Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if current > schema_version() {
        return Err(AppError::msg(
            "This data was saved by a newer version of The Smart School Fees. Please install the latest version.",
        ));
    }
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let v = i as i64 + 1;
        if v > current {
            conn.execute_batch(&format!("BEGIN; {sql}; PRAGMA user_version = {v}; COMMIT;"))?;
        }
    }
    install_change_triggers(conn)?;
    // Indexes for large schools (thousands of students). Adding them does not change the data
    // format, so they are created on open instead of in a numbered migration.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_payments_device ON payments(device_code, campus_id, seq);
         CREATE INDEX IF NOT EXISTS idx_payments_campus_date ON payments(campus_id, date);
         CREATE INDEX IF NOT EXISTS idx_invoices_campus_period ON invoices(campus_id, period);
         CREATE INDEX IF NOT EXISTS idx_charges_invoice ON charges(invoice_id);
         CREATE INDEX IF NOT EXISTS idx_activity_campus ON activity_log(campus_id, at);",
    )?;
    Ok(())
}

/// Every insert/update on a synced table bumps `sync_counter.seq` (this computer has something
/// new to send) and notes the row in `pending_changes`, so only changed rows are uploaded.
/// Merges from other computers set `merging = 1` so they do not count as local changes.
///
/// `pending_changes` and `applied_packs` belong to this computer only; they are never synced.
fn install_change_triggers(conn: &Connection) -> AppResult<()> {
    let mut sql = String::from(
        "CREATE TABLE IF NOT EXISTS pending_changes (tbl TEXT NOT NULL, row_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (tbl, row_id)) WITHOUT ROWID;
         DROP INDEX IF EXISTS idx_pending_seq;
         CREATE TABLE IF NOT EXISTS applied_packs (id TEXT PRIMARY KEY, at INTEGER NOT NULL DEFAULT 0);\n",
    );
    for t in SYNC_TABLES {
        for op in ["insert", "update"] {
            sql.push_str(&format!(
                // Delete then insert (not INSERT OR REPLACE): inside a trigger SQLite applies the
                // conflict rule of the statement that fired it, which would make OR REPLACE fail.
                "DROP TRIGGER IF EXISTS trg_{t}_{op};
                 DROP TRIGGER IF EXISTS trg2_{t}_{op};
                 CREATE TRIGGER IF NOT EXISTS trg3_{t}_{op} AFTER {op} ON {t}
                 WHEN (SELECT merging FROM sync_counter WHERE id = 1) = 0
                 BEGIN
                   UPDATE sync_counter SET seq = seq + 1 WHERE id = 1;
                   DELETE FROM pending_changes WHERE tbl = '{t}' AND row_id = NEW.id;
                   INSERT INTO pending_changes (tbl, row_id, seq) VALUES ('{t}', NEW.id, (SELECT seq FROM sync_counter WHERE id = 1));
                 END;\n",
                op = op.to_uppercase()
            ));
        }
    }
    conn.execute_batch(&sql)?;
    Ok(())
}

/// Number of changed rows not yet sent online.
pub fn pending_rows(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM pending_changes", [], |r| r.get(0))?)
}

// ---------- small helpers ----------

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn meta_get(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM sync_meta WHERE key = ?1", [key], |r| r.get(0))
        .optional()?)
}

pub fn meta_set(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO sync_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn meta_del(conn: &Connection, key: &str) -> AppResult<()> {
    conn.execute("DELETE FROM sync_meta WHERE key = ?1", [key])?;
    Ok(())
}

pub fn change_seq(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("SELECT seq FROM sync_counter WHERE id = 1", [], |r| r.get(0))?)
}

/// This installation's permanent id (never synced).
pub fn device_id(conn: &Connection) -> AppResult<String> {
    if let Some(id) = meta_get(conn, "device_id")? {
        return Ok(id);
    }
    let id = new_id();
    meta_set(conn, "device_id", &id)?;
    Ok(id)
}

/// Short number of this computer, used in receipt numbers (R1-00001, R2-00001, …) so two
/// computers working offline can never issue the same receipt number.
pub fn device_code(conn: &Connection) -> AppResult<i64> {
    let id = device_id(conn)?;
    let existing: Option<i64> = conn
        .query_row("SELECT code FROM devices WHERE id = ?1 AND deleted = 0", [&id], |r| r.get(0))
        .optional()?;
    if let Some(code) = existing {
        let clash: i64 = conn.query_row(
            "SELECT COUNT(*) FROM devices WHERE code = ?1 AND id <> ?2 AND deleted = 0 AND created_at < (SELECT created_at FROM devices WHERE id = ?2)",
            params![code, id],
            |r| r.get(0),
        )?;
        if clash == 0 {
            return Ok(code);
        }
    }
    // New device, or an older device already owns our code (two offline setups merged).
    let next: i64 = conn.query_row(
        "SELECT COALESCE(MAX(code), 0) + 1 FROM devices WHERE id <> ?1",
        [&id],
        |r| r.get(0),
    )?;
    let name = hostname::get().map(|h| h.to_string_lossy().to_string()).unwrap_or_default();
    let now = now_ms();
    conn.execute(
        "INSERT INTO devices (id, code, name, last_seen, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4, ?4)
         ON CONFLICT(id) DO UPDATE SET code = excluded.code, name = excluded.name, updated_at = MAX(excluded.updated_at, devices.updated_at + 1)",
        params![id, next, name, now],
    )?;
    Ok(next)
}

/// Append an entry to the audit trail.
pub fn log_activity(conn: &Connection, campus_id: &str, user_id: &str, user_name: &str, action: &str, details: &str) -> AppResult<()> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO activity_log (id, campus_id, at, user_id, user_name, action, details, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?3, ?3)",
        params![new_id(), campus_id, now, user_id, user_name, action, details],
    )?;
    Ok(())
}

/// Audit entry for the signed-in user at their current campus.
pub fn log(conn: &Connection, me: &crate::state::SessionUser, action: &str, details: &str) -> AppResult<()> {
    log_activity(conn, &me.campus_id, &me.id, &me.full_name, action, details)
}

/// True when SQLite finds no damage in the database file.
pub fn healthy(conn: &Connection) -> bool {
    conn.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0)).map(|s| s == "ok").unwrap_or(false)
}

/// Soft-delete a row (keeps a tombstone so the delete reaches other computers).
pub fn soft_delete(conn: &Connection, table: &str, id: &str) -> AppResult<usize> {
    debug_assert!(SYNC_TABLES.contains(&table));
    Ok(conn.execute(
        &format!("UPDATE {table} SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE id = ?2 AND deleted = 0"),
        params![now_ms(), id],
    )?)
}
