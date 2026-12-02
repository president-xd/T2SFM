use crate::db::{log, new_id, now_ms, soft_delete};
use crate::error::{bail, AppResult};
use crate::state::{AppState, ACCOUNTANT, VIEWER};
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Expense {
    pub id: String,
    pub date: String,
    pub category: String,
    pub description: String,
    pub amount: i64,
    pub method: String,
    pub paid_to: String,
    pub reference: String,
    pub created_by: String,
    pub created_by_name: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ExpenseFilter {
    pub from: String,
    pub to: String,
    pub category: String,
    pub search: String,
    pub campus_id: String,
}

pub fn query_expenses(conn: &Connection, f: &ExpenseFilter) -> AppResult<Vec<Expense>> {
    let like = format!("%{}%", f.search.trim());
    let mut stmt = conn.prepare(
        "SELECT e.id, e.date, e.category, e.description, e.amount, e.method, e.paid_to, e.reference, e.created_by, COALESCE(u.full_name, '')
         FROM expenses e LEFT JOIN users u ON u.id = e.created_by
         WHERE e.deleted = 0 AND e.campus_id = ?5 AND (?1 = '' OR e.date >= ?1) AND (?2 = '' OR e.date <= ?2) AND (?3 = '' OR e.category = ?3)
           AND (?4 = '%%' OR e.description LIKE ?4 OR e.paid_to LIKE ?4 OR e.reference LIKE ?4)
         ORDER BY e.date DESC, e.created_at DESC",
    )?;
    let rows = stmt
        .query_map(params![f.from, f.to, f.category, like, f.campus_id], |r| {
            Ok(Expense {
                id: r.get(0)?,
                date: r.get(1)?,
                category: r.get(2)?,
                description: r.get(3)?,
                amount: r.get(4)?,
                method: r.get(5)?,
                paid_to: r.get(6)?,
                reference: r.get(7)?,
                created_by: r.get(8)?,
                created_by_name: r.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn list_expenses(state: State<'_, AppState>, filter: ExpenseFilter) -> AppResult<Vec<Expense>> {
    let me = state.require(VIEWER)?;
    query_expenses(&state.conn(), &ExpenseFilter { campus_id: me.campus_id, ..filter })
}

#[tauri::command]
pub async fn expense_categories(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    state.require(VIEWER)?;
    let conn = state.conn();
    let mut cats: Vec<String> = [
        "Salaries", "Rent", "Electricity", "Gas", "Water", "Internet & Phone", "Stationery", "Maintenance & Repairs",
        "Transport & Fuel", "Events", "Cleaning", "Furniture & Equipment", "Taxes & Fees", "Miscellaneous",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let mut stmt = conn.prepare("SELECT DISTINCT category FROM expenses WHERE deleted = 0 AND category <> ''")?;
    for c in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let c = c?;
        if !cats.iter().any(|x| x.eq_ignore_ascii_case(&c)) {
            cats.push(c);
        }
    }
    cats.sort_by_key(|c| c.to_lowercase());
    Ok(cats)
}

#[tauri::command]
pub async fn save_expense(state: State<'_, AppState>, input: Expense) -> AppResult<String> {
    let me = state.require(ACCOUNTANT)?;
    if input.amount <= 0 {
        bail!("Amount must be greater than zero.");
    }
    if NaiveDate::parse_from_str(&input.date, "%Y-%m-%d").is_err() {
        bail!("Please enter a valid date.");
    }
    if input.category.trim().is_empty() {
        bail!("Please choose a category.");
    }
    let conn = state.conn();
    let now = now_ms();
    let method = if input.method.trim().is_empty() { "cash" } else { input.method.trim() };
    let id = if input.id.is_empty() {
        let id = new_id();
        conn.execute(
            "INSERT INTO expenses (id, date, category, description, amount, method, paid_to, reference, created_by, created_at, updated_at, campus_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11)",
            params![id, input.date, input.category.trim(), input.description.trim(), input.amount, method, input.paid_to.trim(), input.reference.trim(), me.id, now, me.campus_id],
        )?;
        id
    } else {
        conn.execute(
            "UPDATE expenses SET date = ?2, category = ?3, description = ?4, amount = ?5, method = ?6, paid_to = ?7, reference = ?8,
                updated_at = MAX(?9, updated_at + 1) WHERE id = ?1",
            params![input.id, input.date, input.category.trim(), input.description.trim(), input.amount, method, input.paid_to.trim(), input.reference.trim(), now],
        )?;
        input.id.clone()
    };
    log(&conn, &me, if input.id.is_empty() { "Added expense" } else { "Updated expense" },
        &format!("{}, {} ({})", input.category.trim(), input.amount as f64 / 100.0, input.description.trim()),
    )?;
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn delete_expense(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ACCOUNTANT)?;
    let conn = state.conn();
    let (cat, amount): (String, i64) = conn.query_row("SELECT category, amount FROM expenses WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    soft_delete(&conn, "expenses", &id)?;
    log(&conn, &me, "Deleted expense", &format!("{cat}, {}", amount as f64 / 100.0))?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}
