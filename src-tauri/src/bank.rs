//! Bank accounts parents pay into. They are printed on every fee voucher of the campus.

use crate::db::{log, new_id, now_ms, soft_delete};
use crate::error::{bail, AppResult};
use crate::state::{AppState, ADMIN, VIEWER};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct BankAccount {
    pub id: String,
    pub campus_id: String,
    pub bank_name: String,
    pub account_title: String,
    pub account_number: String,
    pub iban: String,
    pub branch: String,
    pub sort_order: i64,
    pub active: bool,
}

pub fn accounts_for_campus(conn: &Connection, campus_id: &str, only_active: bool) -> AppResult<Vec<BankAccount>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, campus_id, bank_name, account_title, account_number, iban, branch, sort_order, active FROM bank_accounts
         WHERE deleted = 0 AND campus_id = ?1 AND (?2 = 0 OR active = 1) ORDER BY sort_order, bank_name COLLATE NOCASE",
    )?;
    let rows = stmt
        .query_map(params![campus_id, only_active as i64], |r| {
            Ok(BankAccount {
                id: r.get(0)?,
                campus_id: r.get(1)?,
                bank_name: r.get(2)?,
                account_title: r.get(3)?,
                account_number: r.get(4)?,
                iban: r.get(5)?,
                branch: r.get(6)?,
                sort_order: r.get(7)?,
                active: r.get::<_, i64>(8)? == 1,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Bank accounts of the current campus (or of `campus_id` for administrators of all campuses).
#[tauri::command]
pub async fn list_bank_accounts(state: State<'_, AppState>, campus_id: Option<String>) -> AppResult<Vec<BankAccount>> {
    let me = state.require(VIEWER)?;
    let campus = match campus_id.filter(|c| !c.is_empty()) {
        Some(c) if me.all_campuses() => c,
        _ => me.campus_id.clone(),
    };
    accounts_for_campus(&state.conn(), &campus, false)
}

pub fn insert_account(conn: &Connection, a: &BankAccount, now: i64) -> AppResult<String> {
    let id = new_id();
    conn.execute(
        "INSERT INTO bank_accounts (id, campus_id, bank_name, account_title, account_number, iban, branch, sort_order, active, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
        params![
            id,
            a.campus_id,
            a.bank_name.trim(),
            a.account_title.trim(),
            a.account_number.trim(),
            a.iban.trim().to_uppercase(),
            a.branch.trim(),
            a.sort_order,
            a.active as i64,
            now
        ],
    )?;
    Ok(id)
}

#[tauri::command]
pub async fn save_bank_account(state: State<'_, AppState>, input: BankAccount) -> AppResult<String> {
    let me = state.require(ADMIN)?;
    if input.bank_name.trim().is_empty() || input.account_number.trim().is_empty() {
        bail!("Please enter the bank name and the account number.");
    }
    let campus = if input.campus_id.is_empty() || !me.all_campuses() { me.campus_id.clone() } else { input.campus_id.clone() };
    let conn = state.conn();
    let now = now_ms();
    let id = if input.id.is_empty() {
        insert_account(&conn, &BankAccount { campus_id: campus, ..input.clone() }, now)?
    } else {
        conn.execute(
            "UPDATE bank_accounts SET bank_name = ?2, account_title = ?3, account_number = ?4, iban = ?5, branch = ?6, sort_order = ?7,
                active = ?8, updated_at = MAX(?9, updated_at + 1) WHERE id = ?1",
            params![
                input.id,
                input.bank_name.trim(),
                input.account_title.trim(),
                input.account_number.trim(),
                input.iban.trim().to_uppercase(),
                input.branch.trim(),
                input.sort_order,
                input.active as i64,
                now
            ],
        )?;
        input.id.clone()
    };
    log(&conn, &me, "Saved bank account", &format!("{}, {}", input.bank_name.trim(), input.account_number.trim()))?;
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_bank_account(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let conn = state.conn();
    let (bank, number): (String, String) =
        conn.query_row("SELECT bank_name, account_number FROM bank_accounts WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    soft_delete(&conn, "bank_accounts", &id)?;
    log(&conn, &me, "Removed bank account", &format!("{bank}, {number}"))?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}
