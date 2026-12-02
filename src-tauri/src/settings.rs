use crate::db::{log, now_ms};
use crate::error::AppResult;
use crate::state::{AppState, ADMIN, VIEWER};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use tauri::State;

/// Every school setting with its default. Amount settings are stored in minor units (cents).
pub const DEFAULTS: &[(&str, &str)] = &[
    ("school_name", "The Smart School"),
    ("currency", "Rs."),
    ("decimals", "0"),
    ("academic_year", ""),
    // Month the school year starts (1 to 12); used for promotion and yearly reports.
    ("session_start_month", "8"),
    ("voucher_due_day", "10"),
    ("voucher_note", "Please pay the fee before the due date. A late payment fine applies after the due date."),
    ("receipt_footer", "Thank you. Please keep this receipt safe."),
    ("receipt_size", "half"),
    ("late_fee_mode", "none"),
    ("late_fee_amount", "0"),
    ("late_fee_max", "0"),
    ("phone_country_code", "92"),
    (
        "reminder_template",
        "Dear {guardian}, the fee of {student} ({class}) of {amount} is still due at {school}, {campus}. Kindly pay at your earliest. Thank you.",
    ),
];

pub fn load(conn: &Connection) -> AppResult<HashMap<String, String>> {
    let mut map: HashMap<String, String> = DEFAULTS.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let mut stmt = conn.prepare("SELECT id, value FROM settings WHERE deleted = 0")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (k, v) = row?;
        map.insert(k, v);
    }
    Ok(map)
}

pub fn get(conn: &Connection, key: &str) -> AppResult<String> {
    Ok(load(conn)?.remove(key).unwrap_or_default())
}

pub fn get_i64(conn: &Connection, key: &str) -> AppResult<i64> {
    Ok(get(conn, key)?.trim().parse().unwrap_or(0))
}

pub fn put(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO settings (id, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(id) DO UPDATE SET value = excluded.value, deleted = 0, updated_at = MAX(excluded.updated_at, settings.updated_at + 1)
         WHERE settings.value <> excluded.value OR settings.deleted = 1",
        params![key, value, now],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> AppResult<HashMap<String, String>> {
    state.require(VIEWER)?;
    load(&state.conn())
}

#[tauri::command]
pub async fn save_settings(state: State<'_, AppState>, values: HashMap<String, String>) -> AppResult<()> {
    let user = state.require(ADMIN)?;
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let allowed: Vec<&str> = DEFAULTS.iter().map(|(k, _)| *k).collect();
    let mut changed = Vec::new();
    for (k, v) in &values {
        if allowed.contains(&k.as_str()) {
            put(&tx, k, v.trim())?;
            changed.push(k.as_str());
        }
    }
    changed.sort();
    log(&tx, &user, "Updated settings", &changed.join(", "))?;
    tx.commit()?;
    Ok(())
}
