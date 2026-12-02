//! Classes, fee heads and the class-wise fee structure (all per campus).

use crate::db::{log, new_id, now_ms, soft_delete};
use crate::error::{bail, AppResult};
use crate::state::{AppState, ADMIN, VIEWER};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClassRow {
    pub id: String,
    pub name: String,
    pub sections: String,
    pub sort_order: i64,
    pub student_count: i64,
}

pub fn classes(conn: &Connection, campus_id: &str) -> AppResult<Vec<ClassRow>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.name, c.sections, c.sort_order,
                (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.deleted = 0 AND s.status = 'active')
         FROM classes c WHERE c.deleted = 0 AND c.campus_id = ?1 ORDER BY c.sort_order, c.name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([campus_id], |r| {
            Ok(ClassRow { id: r.get(0)?, name: r.get(1)?, sections: r.get(2)?, sort_order: r.get(3)?, student_count: r.get(4)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn list_classes(state: State<'_, AppState>) -> AppResult<Vec<ClassRow>> {
    let me = state.require(VIEWER)?;
    classes(&state.conn(), &me.campus_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassInput {
    pub id: Option<String>,
    pub name: String,
    pub sections: String,
    pub sort_order: i64,
}

fn clean_sections(s: &str) -> String {
    s.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect::<Vec<_>>().join(",")
}

#[tauri::command]
pub async fn save_class(state: State<'_, AppState>, input: ClassInput) -> AppResult<String> {
    let me = state.require(ADMIN)?;
    let name = input.name.trim();
    if name.is_empty() {
        bail!("Please enter the class name.");
    }
    let conn = state.conn();
    let id = input.id.clone().filter(|s| !s.is_empty()).unwrap_or_default();
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM classes WHERE deleted = 0 AND campus_id = ?1 AND lower(name) = lower(?2) AND id <> ?3",
        params![me.campus_id, name, id],
        |r| r.get(0),
    )?;
    if dup > 0 {
        bail!("{name} already exists at this campus.");
    }
    let now = now_ms();
    let sections = clean_sections(&input.sections);
    let id = if id.is_empty() {
        let id = new_id();
        conn.execute(
            "INSERT INTO classes (id, campus_id, name, sections, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, me.campus_id, name, sections, input.sort_order, now],
        )?;
        log(&conn, &me, "Added class", name)?;
        id
    } else {
        conn.execute(
            "UPDATE classes SET name = ?1, sections = ?2, sort_order = ?3, updated_at = MAX(?4, updated_at + 1) WHERE id = ?5",
            params![name, sections, input.sort_order, now, id],
        )?;
        log(&conn, &me, "Updated class", name)?;
        id
    };
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_class(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let conn = state.conn();
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM students WHERE class_id = ?1 AND deleted = 0 AND status = 'active'",
        [&id],
        |r| r.get(0),
    )?;
    if n > 0 {
        bail!("This class has {n} active student(s). Please move them to another class first.");
    }
    let name: String = conn.query_row("SELECT name FROM classes WHERE id = ?1", [&id], |r| r.get(0))?;
    soft_delete(&conn, "classes", &id)?;
    log(&conn, &me, "Removed class", &name)?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- fee heads ----------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FeeHead {
    pub id: String,
    pub name: String,
    /// "monthly" (recurring; `months` limits which months, empty = every month) or "once".
    pub frequency: String,
    pub months: String,
    pub sort_order: i64,
    pub active: bool,
}

impl FeeHead {
    pub fn applies_in(&self, month: u32) -> bool {
        if !self.active || self.frequency != "monthly" {
            return false;
        }
        let m = self.months.trim();
        m.is_empty() || m.split(',').any(|x| x.trim().parse::<u32>().ok() == Some(month))
    }
}

pub fn fee_heads(conn: &Connection, campus_id: &str) -> AppResult<Vec<FeeHead>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, frequency, months, sort_order, active FROM fee_heads WHERE deleted = 0 AND campus_id = ?1 ORDER BY sort_order, name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map([campus_id], |r| {
            Ok(FeeHead {
                id: r.get(0)?,
                name: r.get(1)?,
                frequency: r.get(2)?,
                months: r.get(3)?,
                sort_order: r.get(4)?,
                active: r.get::<_, i64>(5)? == 1,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn list_fee_heads(state: State<'_, AppState>) -> AppResult<Vec<FeeHead>> {
    let me = state.require(VIEWER)?;
    fee_heads(&state.conn(), &me.campus_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeeHeadInput {
    pub id: Option<String>,
    pub name: String,
    pub frequency: String,
    pub months: String,
    pub sort_order: i64,
    pub active: bool,
}

#[tauri::command]
pub async fn save_fee_head(state: State<'_, AppState>, input: FeeHeadInput) -> AppResult<String> {
    let me = state.require(ADMIN)?;
    let name = input.name.trim();
    if name.is_empty() {
        bail!("Please enter the fee name.");
    }
    if input.frequency != "monthly" && input.frequency != "once" {
        bail!("Please choose how often this fee is charged.");
    }
    let months = input
        .months
        .split(',')
        .filter_map(|m| m.trim().parse::<u32>().ok())
        .filter(|m| (1..=12).contains(m))
        .map(|m| m.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let conn = state.conn();
    let id = input.id.clone().filter(|s| !s.is_empty()).unwrap_or_default();
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM fee_heads WHERE deleted = 0 AND campus_id = ?1 AND lower(name) = lower(?2) AND id <> ?3",
        params![me.campus_id, name, id],
        |r| r.get(0),
    )?;
    if dup > 0 {
        bail!("{name} already exists at this campus.");
    }
    let now = now_ms();
    let id = if id.is_empty() {
        let id = new_id();
        conn.execute(
            "INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![id, me.campus_id, name, input.frequency, months, input.sort_order, input.active as i64, now],
        )?;
        log(&conn, &me, "Added fee type", name)?;
        id
    } else {
        conn.execute(
            "UPDATE fee_heads SET name = ?1, frequency = ?2, months = ?3, sort_order = ?4, active = ?5, updated_at = MAX(?6, updated_at + 1) WHERE id = ?7",
            params![name, input.frequency, months, input.sort_order, input.active as i64, now, id],
        )?;
        log(&conn, &me, "Updated fee type", name)?;
        id
    };
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_fee_head(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let conn = state.conn();
    let name: String = conn.query_row("SELECT name FROM fee_heads WHERE id = ?1", [&id], |r| r.get(0))?;
    soft_delete(&conn, "fee_heads", &id)?;
    log(&conn, &me, "Removed fee type", &name)?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- fee structure ----------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ClassFee {
    pub class_id: String,
    pub fee_head_id: String,
    pub amount: i64,
}

pub fn class_fee_id(class_id: &str, head_id: &str) -> String {
    format!("{class_id}:{head_id}")
}

pub fn fee_structure(conn: &Connection, campus_id: &str) -> AppResult<Vec<ClassFee>> {
    let mut stmt = conn.prepare(
        "SELECT cf.class_id, cf.fee_head_id, cf.amount FROM class_fees cf JOIN classes c ON c.id = cf.class_id
         WHERE cf.deleted = 0 AND cf.amount <> 0 AND c.campus_id = ?1",
    )?;
    let rows = stmt
        .query_map([campus_id], |r| Ok(ClassFee { class_id: r.get(0)?, fee_head_id: r.get(1)?, amount: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn get_fee_structure(state: State<'_, AppState>) -> AppResult<Vec<ClassFee>> {
    let me = state.require(VIEWER)?;
    fee_structure(&state.conn(), &me.campus_id)
}

#[tauri::command]
pub async fn save_fee_structure(state: State<'_, AppState>, entries: Vec<ClassFee>) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    for e in &entries {
        if e.amount < 0 {
            bail!("Fee amounts cannot be negative.");
        }
        tx.execute(
            "INSERT INTO class_fees (id, class_id, fee_head_id, amount, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET amount = excluded.amount, deleted = 0, updated_at = MAX(excluded.updated_at, class_fees.updated_at + 1)
             WHERE class_fees.amount <> excluded.amount OR class_fees.deleted = 1",
            params![class_fee_id(&e.class_id, &e.fee_head_id), e.class_id, e.fee_head_id, e.amount, now],
        )?;
    }
    log(&tx, &me, "Updated fee structure", &format!("{} amount(s)", entries.len()))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}
