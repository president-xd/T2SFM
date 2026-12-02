use crate::db::{log, new_id, now_ms, soft_delete};
use crate::error::{bail, AppResult};
use crate::ledger;
use crate::state::{AppState, ACCOUNTANT, ADMIN, VIEWER};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Student {
    pub id: String,
    pub admission_no: String,
    pub roll_no: String,
    pub name: String,
    pub father_name: String,
    pub mother_name: String,
    pub gender: String,
    pub dob: String,
    pub phone: String,
    pub phone2: String,
    pub email: String,
    pub address: String,
    pub class_id: String,
    pub section: String,
    pub admission_date: String,
    pub status: String,
    pub family_code: String,
    pub notes: String,
    pub campus_id: String,
    /// First month (YYYY-MM) fees are charged. Vouchers are never made for earlier months.
    pub fee_start: String,
}

pub const STUDENT_COLS: &str = "id, admission_no, roll_no, name, father_name, mother_name, gender, dob, phone, phone2, email, address, class_id, section, admission_date, status, family_code, notes, campus_id, fee_start";

pub fn student_from_row(r: &Row) -> rusqlite::Result<Student> {
    Ok(Student {
        id: r.get(0)?,
        admission_no: r.get(1)?,
        roll_no: r.get(2)?,
        name: r.get(3)?,
        father_name: r.get(4)?,
        mother_name: r.get(5)?,
        gender: r.get(6)?,
        dob: r.get(7)?,
        phone: r.get(8)?,
        phone2: r.get(9)?,
        email: r.get(10)?,
        address: r.get(11)?,
        class_id: r.get(12)?,
        section: r.get(13)?,
        admission_date: r.get(14)?,
        status: r.get(15)?,
        family_code: r.get(16)?,
        notes: r.get(17)?,
        campus_id: r.get(18)?,
        fee_start: r.get(19)?,
    })
}

pub fn load_student(conn: &Connection, id: &str) -> AppResult<Student> {
    let s = conn
        .query_row(&format!("SELECT {STUDENT_COLS} FROM students WHERE id = ?1 AND deleted = 0"), [id], student_from_row)
        .optional()?;
    match s {
        Some(s) => Ok(s),
        None => bail!("Student not found."),
    }
}

pub fn class_name(conn: &Connection, class_id: &str) -> AppResult<String> {
    Ok(conn
        .query_row("SELECT name FROM classes WHERE id = ?1", [class_id], |r| r.get(0))
        .optional()?
        .unwrap_or_default())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentRow {
    #[serde(flatten)]
    pub student: Student,
    pub class_name: String,
    pub billed: i64,
    pub paid: i64,
    pub balance: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StudentFilter {
    pub search: String,
    pub class_id: String,
    pub section: String,
    /// "" = all, otherwise active / left / graduated
    pub status: String,
}

pub fn query_students(conn: &Connection, campus_id: &str, f: &StudentFilter) -> AppResult<Vec<StudentRow>> {
    let like = format!("%{}%", f.search.trim());
    let sql = format!(
        "SELECT {cols}, COALESCE(c.name, '') FROM students s LEFT JOIN classes c ON c.id = s.class_id
         WHERE s.deleted = 0 AND s.campus_id = ?5
           AND (?1 = '' OR s.class_id = ?1)
           AND (?2 = '' OR s.section = ?2)
           AND (?3 = '' OR s.status = ?3)
           AND (?4 = '%%' OR s.name LIKE ?4 OR s.father_name LIKE ?4 OR s.admission_no LIKE ?4 OR s.phone LIKE ?4 OR s.roll_no LIKE ?4 OR s.family_code LIKE ?4)
         ORDER BY COALESCE(c.sort_order, 9999), c.name, s.section, s.name COLLATE NOCASE",
        cols = STUDENT_COLS.split(", ").map(|c| format!("s.{c}")).collect::<Vec<_>>().join(", ")
    );
    let balances = ledger::balances_in(conn, ledger::Scope::Campus(campus_id))?;
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![f.class_id, f.section, f.status, like, campus_id], |r| {
            let student = student_from_row(r)?;
            let class_name: String = r.get(20)?;
            Ok((student, class_name))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(student, class_name)| {
            let (billed, paid) = balances.get(&student.id).copied().unwrap_or((0, 0));
            StudentRow { student, class_name, billed, paid, balance: billed - paid }
        })
        .collect())
}

#[tauri::command]
pub async fn list_students(state: State<'_, AppState>, filter: StudentFilter) -> AppResult<Vec<StudentRow>> {
    let me = state.require(VIEWER)?;
    query_students(&state.conn(), &me.campus_id, &filter)
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Concession {
    pub fee_head_id: String,
    /// "percent" (value = 0..100) or "fixed" (value in minor units)
    pub kind: String,
    pub value: i64,
    pub reason: String,
}

pub fn concessions(conn: &Connection, student_id: &str) -> AppResult<Vec<Concession>> {
    let mut stmt = conn.prepare(
        "SELECT fee_head_id, kind, value, reason FROM concessions WHERE student_id = ?1 AND deleted = 0 AND value > 0",
    )?;
    let rows = stmt
        .query_map([student_id], |r| Ok(Concession { fee_head_id: r.get(0)?, kind: r.get(1)?, value: r.get(2)?, reason: r.get(3)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentDetail {
    pub student: Student,
    pub class_name: String,
    pub concessions: Vec<Concession>,
    pub siblings: Vec<StudentRow>,
    /// The student's own monthly fees.
    pub fees: Vec<crate::fees::StudentFee>,
    /// What the class charges new admissions today, for comparison.
    pub class_fees: Vec<crate::fees::StudentFee>,
}

#[tauri::command]
pub async fn get_student(state: State<'_, AppState>, id: String) -> AppResult<StudentDetail> {
    state.require(VIEWER)?;
    let conn = state.conn();
    let student = load_student(&conn, &id)?;
    let class_name = class_name(&conn, &student.class_id)?;
    let concessions = concessions(&conn, &id)?;
    let siblings = if student.family_code.trim().is_empty() {
        vec![]
    } else {
        query_students(&conn, &student.campus_id, &StudentFilter { search: student.family_code.clone(), ..Default::default() })?
            .into_iter()
            .filter(|s| s.student.id != id && s.student.family_code.eq_ignore_ascii_case(&student.family_code))
            .collect()
    };
    let fees = crate::fees::student_fees(&conn, &id)?;
    let class_fees = crate::fees::class_fee_list(&conn, &student.class_id)?;
    Ok(StudentDetail { student, class_name, concessions, siblings, fees, class_fees })
}

#[tauri::command]
pub async fn next_admission_no(state: State<'_, AppState>) -> AppResult<String> {
    let me = state.require(VIEWER)?;
    next_admission_no_inner(&state.conn(), &me.campus_id)
}

pub fn next_admission_no_inner(conn: &Connection, campus_id: &str) -> AppResult<String> {
    let mut stmt = conn.prepare("SELECT admission_no FROM students WHERE deleted = 0 AND campus_id = ?1")?;
    let max = stmt
        .query_map([campus_id], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .max()
        .unwrap_or(0);
    Ok((max + 1).to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentSave {
    pub student: Student,
    pub concessions: Vec<Concession>,
    /// One-time fee heads (e.g. Admission Fee) to charge on the next voucher. New students only.
    #[serde(default)]
    pub charge_once_heads: Vec<String>,
    /// This student's own monthly fees. None for a new student = copy the class fees as they are today.
    #[serde(default)]
    pub fees: Option<Vec<crate::fees::StudentFee>>,
}

pub fn validate_student(conn: &Connection, s: &Student) -> AppResult<()> {
    if s.name.trim().is_empty() {
        bail!("Student name is required.");
    }
    if s.class_id.trim().is_empty() {
        bail!("Please select a class.");
    }
    if !["active", "left", "graduated"].contains(&s.status.as_str()) {
        bail!("Unknown status.");
    }
    if !s.admission_no.trim().is_empty() {
        let dup: Option<String> = conn
            .query_row(
                "SELECT name FROM students WHERE deleted = 0 AND campus_id = ?3 AND lower(admission_no) = lower(?1) AND id <> ?2",
                params![s.admission_no.trim(), s.id, s.campus_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(name) = dup {
            bail!("Admission no. {} is already used by {}.", s.admission_no.trim(), name);
        }
    }
    Ok(())
}

/// The month fees start: as given, else the admission month, else this month.
pub fn fee_start_of(s: &Student) -> String {
    let f = s.fee_start.trim();
    if f.len() == 7 {
        return f.to_string();
    }
    if s.admission_date.len() >= 7 {
        return s.admission_date[..7].to_string();
    }
    crate::db::today()[..7].to_string()
}

/// Insert or update a student row. Returns the id.
pub fn upsert_student(conn: &Connection, s: &Student) -> AppResult<String> {
    let now = now_ms();
    let t = |v: &String| v.trim().to_string();
    if s.id.is_empty() {
        let id = new_id();
        conn.execute(
            &format!("INSERT INTO students ({STUDENT_COLS}, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?20, ?21, ?19, ?19)"),
            params![
                id, t(&s.admission_no), t(&s.roll_no), t(&s.name), t(&s.father_name), t(&s.mother_name), s.gender, s.dob,
                t(&s.phone), t(&s.phone2), t(&s.email), t(&s.address), s.class_id, t(&s.section), s.admission_date, s.status,
                t(&s.family_code), t(&s.notes), now, s.campus_id, fee_start_of(s)
            ],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "UPDATE students SET admission_no = ?2, roll_no = ?3, name = ?4, father_name = ?5, mother_name = ?6, gender = ?7, dob = ?8,
                phone = ?9, phone2 = ?10, email = ?11, address = ?12, class_id = ?13, section = ?14, admission_date = ?15, status = ?16,
                family_code = ?17, notes = ?18, fee_start = ?20, updated_at = MAX(?19, updated_at + 1)
             WHERE id = ?1",
            params![
                s.id, t(&s.admission_no), t(&s.roll_no), t(&s.name), t(&s.father_name), t(&s.mother_name), s.gender, s.dob,
                t(&s.phone), t(&s.phone2), t(&s.email), t(&s.address), s.class_id, t(&s.section), s.admission_date, s.status,
                t(&s.family_code), t(&s.notes), now, fee_start_of(s)
            ],
        )?;
        Ok(s.id.clone())
    }
}

#[tauri::command]
pub async fn save_student(state: State<'_, AppState>, input: StudentSave) -> AppResult<String> {
    let me = state.require(ACCOUNTANT)?;
    let mut conn = state.conn();
    let mut student = input.student.clone();
    student.campus_id = if student.id.is_empty() {
        me.campus_id.clone()
    } else {
        load_student(&conn, &student.id)?.campus_id
    };
    validate_student(&conn, &student)?;
    let is_new = student.id.is_empty();
    let tx = conn.transaction()?;
    let id = upsert_student(&tx, &student)?;
    let now = now_ms();

    // Concessions: one row per (student, fee head); value 0 removes it.
    let keep: Vec<&str> = input.concessions.iter().filter(|c| c.value > 0).map(|c| c.fee_head_id.as_str()).collect();
    for c in &input.concessions {
        if c.value <= 0 {
            continue;
        }
        if c.kind != "percent" && c.kind != "fixed" {
            bail!("Unknown concession type.");
        }
        if c.kind == "percent" && c.value > 100 {
            bail!("A percentage concession cannot exceed 100%.");
        }
        tx.execute(
            "INSERT INTO concessions (id, student_id, fee_head_id, kind, value, reason, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
             ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, value = excluded.value, reason = excluded.reason, deleted = 0,
                updated_at = MAX(excluded.updated_at, concessions.updated_at + 1)",
            params![format!("{id}:{}", c.fee_head_id), id, c.fee_head_id, c.kind, c.value, c.reason.trim(), now],
        )?;
    }
    {
        let mut stmt = tx.prepare("SELECT id, fee_head_id FROM concessions WHERE student_id = ?1 AND deleted = 0")?;
        let existing = stmt
            .query_map([&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        for (cid, head) in existing {
            if !keep.contains(&head.as_str()) {
                soft_delete(&tx, "concessions", &cid)?;
            }
        }
    }

    // The student's own monthly fees (kept even when the class fee changes later).
    match &input.fees {
        Some(list) => crate::fees::set_student_fees(&tx, &id, list, now)?,
        None if is_new => crate::fees::copy_class_fees(&tx, &id, &student.class_id, now)?,
        None => {}
    }

    // One-time fees for a new admission become pending charges on the next voucher.
    if is_new {
        for head_id in &input.charge_once_heads {
            let row: Option<(String, i64)> = tx
                .query_row(
                    "SELECT h.name, COALESCE(cf.amount, 0) FROM fee_heads h
                     LEFT JOIN class_fees cf ON cf.fee_head_id = h.id AND cf.class_id = ?2 AND cf.deleted = 0
                     WHERE h.id = ?1 AND h.deleted = 0",
                    params![head_id, student.class_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((name, amount)) = row {
                if amount > 0 {
                    tx.execute(
                        "INSERT INTO charges (id, student_id, fee_head_id, description, amount, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                        params![new_id(), id, head_id, name, amount, me.id, now],
                    )?;
                }
            }
        }
    }

    let action = if is_new { "Admitted student" } else { "Updated student" };
    log(&tx, &me, action, &format!("{} ({})", student.name.trim(), student.admission_no.trim()))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_student(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let mut conn = state.conn();
    let s = load_student(&conn, &id)?;
    let payments: i64 = conn.query_row(
        "SELECT COUNT(*) FROM payments WHERE student_id = ?1 AND deleted = 0 AND voided = 0",
        [&id],
        |r| r.get(0),
    )?;
    if payments > 0 {
        bail!("{} has fee payments on record. Mark the student as 'Left' instead of deleting, so your accounts stay correct.", s.name);
    }
    let tx = conn.transaction()?;
    let invoices: Vec<String> = {
        let mut stmt = tx.prepare("SELECT id FROM invoices WHERE student_id = ?1 AND deleted = 0")?;
        let v = stmt.query_map([&id], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
        v
    };
    for inv in invoices {
        crate::billing::delete_invoice_inner(&tx, &inv)?;
    }
    tx.execute(
        "UPDATE charges SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE student_id = ?2 AND deleted = 0",
        params![now_ms(), id],
    )?;
    soft_delete(&tx, "students", &id)?;
    log(&tx, &me, "Deleted student", &format!("{} ({})", s.name, s.admission_no))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

/// Move students to another class, or mark them graduated / left / active.
#[tauri::command]
pub async fn promote_students(
    state: State<'_, AppState>,
    student_ids: Vec<String>,
    target_class_id: String,
    target_section: String,
    new_status: String,
) -> AppResult<usize> {
    let me = state.require(ACCOUNTANT)?;
    if student_ids.is_empty() {
        bail!("No students selected.");
    }
    let status = if new_status.is_empty() { "active".to_string() } else { new_status };
    if !["active", "left", "graduated"].contains(&status.as_str()) {
        bail!("Unknown status.");
    }
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    let mut n = 0;
    for id in &student_ids {
        n += tx.execute(
            "UPDATE students SET class_id = CASE WHEN ?1 = '' THEN class_id ELSE ?1 END,
                section = CASE WHEN ?1 = '' THEN section ELSE ?2 END,
                status = ?3, updated_at = MAX(?4, updated_at + 1)
             WHERE id = ?5 AND deleted = 0",
            params![target_class_id, target_section.trim(), status, now, id],
        )?;
    }
    let target = if target_class_id.is_empty() { status.clone() } else { class_name(&tx, &target_class_id)? };
    log(&tx, &me, "Promoted / moved students", &format!("{n} student(s) to {target}"))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(n)
}
