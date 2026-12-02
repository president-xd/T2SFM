//! Each student's own monthly fees, and the yearly promotion with fee increases.
//!
//! A student's fee is fixed when they are admitted: if a class charged Rs. 3,000 in January and
//! Rs. 4,000 for students admitted in September, both keep their own amount. When the class fee
//! changes later, only new admissions get the new amount. On promotion the admin's increase is
//! added to each student's own fee (3,000 + 200 = 3,200 and 4,000 + 200 = 4,200).

use crate::db::{log, now_ms};
use crate::error::{bail, AppResult};
use crate::state::{AppState, ADMIN};
use crate::students::load_student;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StudentFee {
    pub fee_head_id: String,
    /// Minor units (paisa).
    pub amount: i64,
}

pub fn fee_row_id(student_id: &str, head_id: &str) -> String {
    format!("{student_id}:{head_id}")
}

pub fn student_fees(conn: &Connection, student_id: &str) -> AppResult<Vec<StudentFee>> {
    let mut stmt = conn.prepare_cached("SELECT fee_head_id, amount FROM student_fees WHERE student_id = ?1 AND deleted = 0")?;
    let rows = stmt
        .query_map([student_id], |r| Ok(StudentFee { fee_head_id: r.get(0)?, amount: r.get(1)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// All personal fees of one campus: (student id, fee head id) -> amount.
pub fn campus_fee_map(conn: &Connection, campus_id: &str) -> AppResult<HashMap<(String, String), i64>> {
    let mut stmt = conn.prepare(
        "SELECT f.student_id, f.fee_head_id, f.amount FROM student_fees f JOIN students s ON s.id = f.student_id
         WHERE f.deleted = 0 AND s.deleted = 0 AND s.campus_id = ?1",
    )?;
    let map = stmt
        .query_map([campus_id], |r| Ok(((r.get::<_, String>(0)?, r.get::<_, String>(1)?), r.get::<_, i64>(2)?)))?
        .collect::<Result<HashMap<_, _>, _>>()?;
    Ok(map)
}

/// What a class charges new admissions today (monthly fee types only).
pub fn class_fee_list(conn: &Connection, class_id: &str) -> AppResult<Vec<StudentFee>> {
    let mut stmt = conn.prepare_cached(
        "SELECT cf.fee_head_id, cf.amount FROM class_fees cf JOIN fee_heads h ON h.id = cf.fee_head_id AND h.deleted = 0
         WHERE cf.class_id = ?1 AND cf.deleted = 0 AND cf.amount > 0 AND h.frequency = 'monthly'",
    )?;
    let rows = stmt
        .query_map([class_id], |r| Ok(StudentFee { fee_head_id: r.get(0)?, amount: r.get(1)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn set_student_fee(conn: &Connection, student_id: &str, head_id: &str, amount: i64, now: i64) -> AppResult<()> {
    if amount < 0 {
        bail!("A fee cannot be less than zero.");
    }
    let mut stmt = conn.prepare_cached(
        "INSERT INTO student_fees (id, student_id, fee_head_id, amount, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET amount = excluded.amount, deleted = 0, updated_at = MAX(excluded.updated_at, student_fees.updated_at + 1)
         WHERE student_fees.amount <> excluded.amount OR student_fees.deleted = 1",
    )?;
    stmt.execute(params![fee_row_id(student_id, head_id), student_id, head_id, amount, now])?;
    Ok(())
}

pub fn set_student_fees(conn: &Connection, student_id: &str, list: &[StudentFee], now: i64) -> AppResult<()> {
    for f in list {
        set_student_fee(conn, student_id, &f.fee_head_id, f.amount, now)?;
    }
    Ok(())
}

/// Give a newly admitted student the class's current monthly fees as their own.
pub fn copy_class_fees(conn: &Connection, student_id: &str, class_id: &str, now: i64) -> AppResult<()> {
    let list = class_fee_list(conn, class_id)?;
    set_student_fees(conn, student_id, &list, now)
}

/// Set one fee type for every studying student of a class to the class amount
/// ("also apply the new fee to current students").
#[tauri::command]
pub async fn apply_class_fee_to_students(state: State<'_, AppState>, class_id: String, fee_head_id: String) -> AppResult<usize> {
    let me = state.require(ADMIN)?;
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let amount: i64 = tx
        .query_row(
            "SELECT amount FROM class_fees WHERE class_id = ?1 AND fee_head_id = ?2 AND deleted = 0",
            params![class_id, fee_head_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let ids: Vec<String> = {
        let mut stmt = tx.prepare("SELECT id FROM students WHERE class_id = ?1 AND deleted = 0 AND status = 'active'")?;
        let v = stmt.query_map([&class_id], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
        v
    };
    let now = now_ms();
    for id in &ids {
        set_student_fee(&tx, id, &fee_head_id, amount, now)?;
    }
    let (class, head): (String, String) = tx.query_row(
        "SELECT (SELECT name FROM classes WHERE id = ?1), (SELECT name FROM fee_heads WHERE id = ?2)",
        params![class_id, fee_head_id],
        |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get::<_, Option<String>>(1)?.unwrap_or_default())),
    )?;
    log(&tx, &me, "Applied class fee to current students", &format!("{class}, {head}: {} student(s)", ids.len()))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(ids.len())
}

/// Change one student's own fee for one fee type.
#[tauri::command]
pub async fn set_student_fee_cmd(state: State<'_, AppState>, student_id: String, fee_head_id: String, amount: i64) -> AppResult<()> {
    let me = state.require(crate::state::ACCOUNTANT)?;
    let conn = state.conn();
    let s = load_student(&conn, &student_id)?;
    set_student_fee(&conn, &student_id, &fee_head_id, amount, now_ms())?;
    log(&conn, &me, "Changed a student's fee", &format!("{} ({}): {}", s.name, s.admission_no, amount as f64 / 100.0))?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- yearly promotion ----------------

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PromotionMove {
    pub student_id: String,
    /// "promote" (to the next class), "keep" (failed, stays in the same class), "graduate" or "left".
    pub action: String,
    #[serde(default)]
    pub to_class_id: String,
    #[serde(default)]
    pub to_section: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FeeIncrement {
    /// The class the students are leaving.
    pub from_class_id: String,
    pub fee_head_id: String,
    /// Added to each student's own fee (minor units, can be negative).
    pub amount: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromotionInput {
    pub moves: Vec<PromotionMove>,
    pub increments: Vec<FeeIncrement>,
    /// Also raise the fee of students who stay in the same class.
    #[serde(default)]
    pub increase_kept_back: bool,
    /// Optional new session name, e.g. "2027-28".
    #[serde(default)]
    pub new_session: String,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PromotionResult {
    pub promoted: i64,
    pub kept_back: i64,
    pub graduated: i64,
    pub left: i64,
    pub fees_increased: i64,
}

pub fn promote_inner(conn: &Connection, input: &PromotionInput, campus_id: &str) -> AppResult<PromotionResult> {
    let mut inc: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for i in input.increments.iter().filter(|i| i.amount != 0) {
        inc.entry(i.from_class_id.clone()).or_default().push((i.fee_head_id.clone(), i.amount));
    }
    let now = now_ms();
    let mut res = PromotionResult::default();
    for m in &input.moves {
        let s = load_student(conn, &m.student_id)?;
        if s.campus_id != campus_id {
            bail!("{} belongs to another campus.", s.name);
        }
        let raise = m.action == "promote" || (m.action == "keep" && input.increase_kept_back);
        if raise {
            if let Some(list) = inc.get(&s.class_id) {
                let own: HashMap<String, i64> = student_fees(conn, &s.id)?.into_iter().map(|f| (f.fee_head_id, f.amount)).collect();
                let class: HashMap<String, i64> =
                    class_fee_list(conn, &s.class_id)?.into_iter().map(|f| (f.fee_head_id, f.amount)).collect();
                let mut changed = false;
                for (head, amount) in list {
                    let base = own.get(head).or_else(|| class.get(head)).copied().unwrap_or(0);
                    if base == 0 {
                        continue; // the student does not pay this fee (or was given it free)
                    }
                    set_student_fee(conn, &s.id, head, (base + amount).max(0), now)?;
                    changed = true;
                }
                if changed {
                    res.fees_increased += 1;
                }
            }
        }
        match m.action.as_str() {
            "promote" => {
                if m.to_class_id.is_empty() {
                    bail!("Please choose the next class for {}.", s.name);
                }
                conn.execute(
                    "UPDATE students SET class_id = ?1, section = ?2, updated_at = MAX(?3, updated_at + 1) WHERE id = ?4",
                    params![m.to_class_id, m.to_section.trim(), now, s.id],
                )?;
                res.promoted += 1;
            }
            "keep" => res.kept_back += 1,
            "graduate" | "left" => {
                let status = if m.action == "graduate" { "graduated" } else { "left" };
                conn.execute(
                    "UPDATE students SET status = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3",
                    params![status, now, s.id],
                )?;
                if m.action == "graduate" {
                    res.graduated += 1;
                } else {
                    res.left += 1;
                }
            }
            other => bail!("Unknown choice '{other}' for {}.", s.name),
        }
    }
    if !input.new_session.trim().is_empty() {
        crate::settings::put(conn, "academic_year", input.new_session.trim())?;
    }
    Ok(res)
}

/// The yearly move to the next class: everyone listed moves up, the ones marked "keep" stay back,
/// and the admin's fee increase is added to each promoted student's own fee.
#[tauri::command]
pub async fn promote_session(state: State<'_, AppState>, input: PromotionInput) -> AppResult<PromotionResult> {
    let me = state.require(ADMIN)?;
    if input.moves.is_empty() {
        bail!("No students to move.");
    }
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let res = promote_inner(&tx, &input, &me.campus_id)?;
    log(
        &tx,
        &me,
        "Moved students to the next class",
        &format!(
            "{} promoted, {} kept back, {} passed out, {} left, fee raised for {}",
            res.promoted, res.kept_back, res.graduated, res.left, res.fees_increased
        ),
    )?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(res)
}
