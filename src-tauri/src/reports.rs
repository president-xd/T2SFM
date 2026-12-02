use crate::db::today;
use crate::error::{AppError, AppResult};
use crate::ledger::{self, period_label};
use crate::payments::{query_payments, PaymentFilter, PaymentRow};
use crate::state::{AppState, ADMIN, VIEWER};
use chrono::{Datelike, Local, NaiveDate};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::State;

fn last_n_periods(n: i32) -> Vec<String> {
    let now = Local::now().date_naive();
    let (mut y, mut m) = (now.year(), now.month() as i32);
    let mut out = Vec::new();
    for _ in 0..n {
        out.push(format!("{y:04}-{m:02}"));
        m -= 1;
        if m == 0 {
            m = 12;
            y -= 1;
        }
    }
    out.reverse();
    out
}

fn sum_i64(conn: &Connection, sql: &str, p: impl rusqlite::Params) -> AppResult<i64> {
    Ok(conn.query_row(sql, p, |r| r.get::<_, Option<i64>>(0))?.unwrap_or(0))
}

fn campus_students(conn: &Connection, campus_id: &str) -> AppResult<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT id FROM students WHERE deleted = 0 AND campus_id = ?1")?;
    let set = stmt.query_map([campus_id], |r| r.get::<_, String>(0))?.collect::<Result<HashSet<_>, _>>()?;
    Ok(set)
}

const BILLED_IN_PERIOD: &str = "SELECT SUM(ii.amount) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.deleted = 0 AND ii.deleted = 0 AND i.period = ?1 AND i.campus_id = ?2";
const COLLECTED_LIKE: &str = "SELECT SUM(amount) FROM payments WHERE deleted = 0 AND voided = 0 AND date LIKE ?1 AND campus_id = ?2";
const EXPENSES_LIKE: &str = "SELECT SUM(amount) FROM expenses WHERE deleted = 0 AND date LIKE ?1 AND campus_id = ?2";

// ---------------- dashboard ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthPoint {
    pub period: String,
    pub label: String,
    pub billed: i64,
    pub collected: i64,
    pub expenses: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassOutstanding {
    pub class_id: String,
    pub class_name: String,
    pub students: i64,
    pub billed: i64,
    pub paid: i64,
    pub outstanding: i64,
    pub defaulters: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodTotal {
    pub method: String,
    pub count: i64,
    pub amount: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dashboard {
    pub active_students: i64,
    pub today_collection: i64,
    pub today_count: i64,
    pub month_collection: i64,
    pub month_billed: i64,
    pub month_expenses: i64,
    pub outstanding: i64,
    pub advance: i64,
    pub defaulters: i64,
    pub monthly: Vec<MonthPoint>,
    pub classes: Vec<ClassOutstanding>,
    pub methods: Vec<MethodTotal>,
    pub recent_payments: Vec<PaymentRow>,
}

fn monthly_points(conn: &Connection, campus_id: &str, periods: &[String]) -> AppResult<Vec<MonthPoint>> {
    periods
        .iter()
        .map(|p| {
            let like = format!("{p}-%");
            Ok(MonthPoint {
                period: p.clone(),
                label: period_label(p),
                billed: sum_i64(conn, BILLED_IN_PERIOD, params![p, campus_id])?,
                collected: sum_i64(conn, COLLECTED_LIKE, params![like, campus_id])?,
                expenses: sum_i64(conn, EXPENSES_LIKE, params![like, campus_id])?,
            })
        })
        .collect()
}

pub fn class_summary(conn: &Connection, campus_id: &str) -> AppResult<Vec<ClassOutstanding>> {
    let balances = ledger::balances_in(conn, ledger::Scope::Campus(campus_id))?;
    let mut by_class: BTreeMap<(i64, String), ClassOutstanding> = BTreeMap::new();
    let mut stmt = conn.prepare(
        "SELECT s.id, s.class_id, COALESCE(c.name, 'No class'), COALESCE(c.sort_order, 9999), s.status FROM students s
         LEFT JOIN classes c ON c.id = s.class_id WHERE s.deleted = 0 AND s.campus_id = ?1",
    )?;
    let rows = stmt
        .query_map([campus_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, String>(4)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (sid, class_id, name, order, status) in rows {
        let (billed, paid) = balances.get(&sid).copied().unwrap_or((0, 0));
        let e = by_class.entry((order, name.clone())).or_insert(ClassOutstanding {
            class_id,
            class_name: name,
            students: 0,
            billed: 0,
            paid: 0,
            outstanding: 0,
            defaulters: 0,
        });
        if status == "active" {
            e.students += 1;
        }
        e.billed += billed;
        e.paid += paid;
        let bal = billed - paid;
        if bal > 0 {
            e.outstanding += bal;
            e.defaulters += 1;
        }
    }
    Ok(by_class.into_values().collect())
}

/// (outstanding, advance, defaulters) for one campus.
fn campus_dues(conn: &Connection, campus_id: &str) -> AppResult<(i64, i64, i64)> {
    let students = campus_students(conn, campus_id)?;
    let balances = ledger::balances_in(conn, ledger::Scope::Campus(campus_id))?;
    let mut out = (0, 0, 0);
    for (sid, (b, p)) in balances.iter().filter(|(k, _)| students.contains(*k)) {
        let _ = sid;
        let bal = b - p;
        if bal > 0 {
            out.0 += bal;
            out.2 += 1;
        } else {
            out.1 += -bal;
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn dashboard(state: State<'_, AppState>) -> AppResult<Dashboard> {
    let me = state.require(VIEWER)?;
    dashboard_inner(&state.conn(), &me.campus_id)
}

pub fn dashboard_inner(conn: &Connection, campus: &str) -> AppResult<Dashboard> {
    let today = today();
    let month = &today[..7];
    let month_like = format!("{month}-%");
    let (outstanding, advance, defaulters) = campus_dues(conn, campus)?;
    let mut stmt = conn.prepare(
        "SELECT method, COUNT(*), SUM(amount) FROM payments WHERE deleted = 0 AND voided = 0 AND date LIKE ?1 AND campus_id = ?2
         GROUP BY method ORDER BY SUM(amount) DESC",
    )?;
    let methods = stmt
        .query_map(params![month_like, campus], |r| Ok(MethodTotal { method: r.get(0)?, count: r.get(1)?, amount: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Dashboard {
        active_students: sum_i64(conn, "SELECT COUNT(*) FROM students WHERE deleted = 0 AND status = 'active' AND campus_id = ?1", [campus])?,
        today_collection: sum_i64(conn, "SELECT SUM(amount) FROM payments WHERE deleted = 0 AND voided = 0 AND date = ?1 AND campus_id = ?2", params![today, campus])?,
        today_count: sum_i64(conn, "SELECT COUNT(*) FROM payments WHERE deleted = 0 AND voided = 0 AND date = ?1 AND campus_id = ?2", params![today, campus])?,
        month_collection: sum_i64(conn, COLLECTED_LIKE, params![month_like, campus])?,
        month_billed: sum_i64(conn, BILLED_IN_PERIOD, params![month, campus])?,
        month_expenses: sum_i64(conn, EXPENSES_LIKE, params![month_like, campus])?,
        outstanding,
        advance,
        defaulters,
        monthly: monthly_points(conn, campus, &last_n_periods(12))?,
        classes: class_summary(conn, campus)?,
        methods,
        recent_payments: query_payments(conn, &PaymentFilter { limit: 8, campus_id: campus.into(), ..Default::default() })?,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampusSummary {
    pub campus_id: String,
    pub campus_name: String,
    pub active_students: i64,
    pub today_collection: i64,
    pub month_collection: i64,
    pub month_expenses: i64,
    pub outstanding: i64,
    pub defaulters: i64,
}

/// Side-by-side figures for every campus (for administrators who see all campuses).
#[tauri::command]
pub async fn campus_overview(state: State<'_, AppState>) -> AppResult<Vec<CampusSummary>> {
    let me = state.require(VIEWER)?;
    if !me.all_campuses() {
        return Err(AppError::Forbidden);
    }
    let conn = state.conn();
    let today = today();
    let month_like = format!("{}-%", &today[..7]);
    crate::auth::campuses(&conn)?
        .into_iter()
        .map(|c| {
            let (outstanding, _, defaulters) = campus_dues(&conn, &c.id)?;
            Ok(CampusSummary {
                active_students: sum_i64(&conn, "SELECT COUNT(*) FROM students WHERE deleted = 0 AND status = 'active' AND campus_id = ?1", [&c.id])?,
                today_collection: sum_i64(
                    &conn,
                    "SELECT SUM(amount) FROM payments WHERE deleted = 0 AND voided = 0 AND date = ?1 AND campus_id = ?2",
                    params![today, c.id],
                )?,
                month_collection: sum_i64(&conn, COLLECTED_LIKE, params![month_like, c.id])?,
                month_expenses: sum_i64(&conn, EXPENSES_LIKE, params![month_like, c.id])?,
                outstanding,
                defaulters,
                campus_id: c.id,
                campus_name: c.name,
            })
        })
        .collect()
}

// ---------------- collection report ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedTotal {
    pub name: String,
    pub count: i64,
    pub amount: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionReport {
    pub rows: Vec<PaymentRow>,
    pub total: i64,
    pub count: i64,
    pub by_method: Vec<NamedTotal>,
    pub by_user: Vec<NamedTotal>,
    pub by_class: Vec<NamedTotal>,
    pub by_day: Vec<NamedTotal>,
}

fn group(rows: &[PaymentRow], key: impl Fn(&PaymentRow) -> String) -> Vec<NamedTotal> {
    let mut m: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for r in rows {
        let e = m.entry(key(r)).or_default();
        e.0 += 1;
        e.1 += r.amount;
    }
    m.into_iter().map(|(name, (count, amount))| NamedTotal { name, count, amount }).collect()
}

#[tauri::command]
pub async fn report_collection(state: State<'_, AppState>, filter: PaymentFilter) -> AppResult<CollectionReport> {
    let me = state.require(VIEWER)?;
    let rows = query_payments(&state.conn(), &PaymentFilter { include_voided: false, campus_id: me.campus_id, ..filter })?;
    Ok(CollectionReport {
        total: rows.iter().map(|r| r.amount).sum(),
        count: rows.len() as i64,
        by_method: group(&rows, |r| r.method.clone()),
        by_user: group(&rows, |r| if r.received_by_name.is_empty() { "Not recorded".into() } else { r.received_by_name.clone() }),
        by_class: group(&rows, |r| if r.class_name.is_empty() { "No class".into() } else { r.class_name.clone() }),
        by_day: group(&rows, |r| r.date.clone()),
        rows,
    })
}

// ---------------- defaulters ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaulterRow {
    pub student_id: String,
    pub name: String,
    pub father_name: String,
    pub admission_no: String,
    pub class_id: String,
    pub class_name: String,
    pub section: String,
    pub phone: String,
    pub status: String,
    pub balance: i64,
    pub unpaid_vouchers: i64,
    pub oldest_unpaid: String,
    pub unpaid_months: String,
    pub last_payment_date: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DefaulterFilter {
    pub class_id: String,
    pub section: String,
    pub min_balance: i64,
    pub min_vouchers: i64,
    pub include_inactive: bool,
    pub only_overdue: bool,
}

#[tauri::command]
pub async fn report_defaulters(state: State<'_, AppState>, filter: DefaulterFilter) -> AppResult<Vec<DefaulterRow>> {
    let me = state.require(VIEWER)?;
    defaulters_inner(&state.conn(), &me.campus_id, &filter)
}

pub fn defaulters_inner(conn: &Connection, campus_id: &str, filter: &DefaulterFilter) -> AppResult<Vec<DefaulterRow>> {
    let calcs = ledger::invoice_calcs_in(conn, ledger::Scope::Campus(campus_id))?;
    let mut unpaid: HashMap<String, Vec<&ledger::InvoiceCalc>> = HashMap::new();
    for c in calcs.iter().filter(|c| c.status != "paid" && (!filter.only_overdue || c.overdue)) {
        unpaid.entry(c.student_id.clone()).or_default().push(c);
    }
    let balances = ledger::balances_in(conn, ledger::Scope::Campus(campus_id))?;
    let mut last_pay: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT student_id, MAX(date) FROM payments WHERE deleted = 0 AND voided = 0 GROUP BY student_id")?;
        for r in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (k, v) = r?;
            last_pay.insert(k, v);
        }
    }
    let mut stmt = conn.prepare(
        "SELECT s.id, s.name, s.father_name, s.admission_no, s.class_id, COALESCE(c.name, ''), s.section, s.phone, s.status
         FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.deleted = 0 AND s.campus_id = ?1
         ORDER BY COALESCE(c.sort_order, 9999), c.name, s.section, s.name COLLATE NOCASE",
    )?;
    let students = stmt
        .query_map([campus_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::new();
    for (id, name, father, adm, class_id, class_name, section, phone, status) in students {
        if !filter.include_inactive && status != "active" {
            continue;
        }
        if !filter.class_id.is_empty() && class_id != filter.class_id {
            continue;
        }
        if !filter.section.is_empty() && section != filter.section {
            continue;
        }
        let (billed, paid) = balances.get(&id).copied().unwrap_or((0, 0));
        let balance = billed - paid;
        let invs = unpaid.get(&id).cloned().unwrap_or_default();
        let min_vouchers = filter.min_vouchers.max(if filter.only_overdue { 1 } else { 0 });
        if balance <= 0 || balance < filter.min_balance || (invs.len() as i64) < min_vouchers {
            continue;
        }
        out.push(DefaulterRow {
            student_id: id.clone(),
            name,
            father_name: father,
            admission_no: adm,
            class_id,
            class_name,
            section,
            phone,
            status,
            balance,
            unpaid_vouchers: invs.len() as i64,
            oldest_unpaid: invs.first().map(|c| c.period.clone()).unwrap_or_default(),
            unpaid_months: invs.iter().map(|c| period_label(&c.period)).collect::<Vec<_>>().join(", "),
            last_payment_date: last_pay.get(&id).cloned().unwrap_or_default(),
        });
    }
    Ok(out)
}

// ---------------- monthly summary ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthSummary {
    pub period: String,
    pub label: String,
    pub gross: i64,
    pub concessions: i64,
    pub fines: i64,
    pub billed: i64,
    pub collected: i64,
    pub expenses: i64,
    pub vouchers: i64,
}

#[tauri::command]
pub async fn report_monthly(state: State<'_, AppState>, year: i32, start_month: u32) -> AppResult<Vec<MonthSummary>> {
    let me = state.require(VIEWER)?;
    let campus = me.campus_id.as_str();
    let conn = state.conn();
    let start = start_month.clamp(1, 12);
    let mut out = Vec::new();
    for i in 0..12u32 {
        let m0 = start - 1 + i;
        let (y, m) = (year + (m0 / 12) as i32, m0 % 12 + 1);
        let p = format!("{y:04}-{m:02}");
        let like = format!("{p}-%");
        let item_sum = |kind_clause: &str| -> AppResult<i64> {
            sum_i64(&conn, &format!("{BILLED_IN_PERIOD} {kind_clause}"), params![p, campus])
        };
        out.push(MonthSummary {
            label: period_label(&p),
            gross: item_sum("AND ii.kind IN ('fee', 'charge')")?,
            concessions: -item_sum("AND ii.kind = 'discount'")?,
            fines: item_sum("AND ii.kind = 'fine'")?,
            billed: item_sum("")?,
            collected: sum_i64(&conn, COLLECTED_LIKE, params![like, campus])?,
            expenses: sum_i64(&conn, EXPENSES_LIKE, params![like, campus])?,
            vouchers: sum_i64(&conn, "SELECT COUNT(*) FROM invoices WHERE deleted = 0 AND period = ?1 AND campus_id = ?2", params![p, campus])?,
            period: p,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn report_classes(state: State<'_, AppState>) -> AppResult<Vec<ClassOutstanding>> {
    let me = state.require(VIEWER)?;
    class_summary(&state.conn(), &me.campus_id)
}

// ---------------- fee types ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadSummary {
    pub name: String,
    pub kind: String,
    pub lines: i64,
    pub amount: i64,
}

#[tauri::command]
pub async fn report_fee_heads(state: State<'_, AppState>, from_period: String, to_period: String) -> AppResult<Vec<HeadSummary>> {
    let me = state.require(VIEWER)?;
    let conn = state.conn();
    let mut stmt = conn.prepare(
        "SELECT CASE WHEN ii.kind = 'discount' THEN 'Concessions and discounts'
                     WHEN ii.kind = 'fine' THEN 'Late payment fines'
                     ELSE COALESCE(h.name, ii.description) END AS label,
                ii.kind, COUNT(*), SUM(ii.amount)
         FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         LEFT JOIN fee_heads h ON h.id = ii.fee_head_id AND ii.fee_head_id <> ''
         WHERE i.deleted = 0 AND ii.deleted = 0 AND i.campus_id = ?3 AND (?1 = '' OR i.period >= ?1) AND (?2 = '' OR i.period <= ?2)
         GROUP BY label, ii.kind
         ORDER BY CASE ii.kind WHEN 'fee' THEN 0 WHEN 'charge' THEN 1 WHEN 'fine' THEN 2 ELSE 3 END, SUM(ii.amount) DESC",
    )?;
    let rows = stmt
        .query_map(params![from_period, to_period, me.campus_id], |r| {
            Ok(HeadSummary { name: r.get(0)?, kind: r.get(1)?, lines: r.get(2)?, amount: r.get(3)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------------- income vs expense ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomeExpense {
    pub months: Vec<MonthPoint>,
    pub by_category: Vec<NamedTotal>,
    pub income: i64,
    pub expense: i64,
}

#[tauri::command]
pub async fn report_income_expense(state: State<'_, AppState>, from: String, to: String) -> AppResult<IncomeExpense> {
    let me = state.require(VIEWER)?;
    let campus = me.campus_id.as_str();
    let conn = state.conn();
    let parse = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok();
    let (Some(f), Some(t)) = (parse(&from), parse(&to)) else {
        return Err(AppError::msg("Please choose a valid date range."));
    };
    let mut periods = Vec::new();
    let (mut y, mut m) = (f.year(), f.month());
    while (y, m) <= (t.year(), t.month()) && periods.len() < 120 {
        periods.push(format!("{y:04}-{m:02}"));
        m += 1;
        if m == 13 {
            m = 1;
            y += 1;
        }
    }
    let months = periods
        .iter()
        .map(|p| {
            let like = format!("{p}-%");
            Ok(MonthPoint {
                period: p.clone(),
                label: period_label(p),
                billed: 0,
                collected: sum_i64(&conn, &format!("{COLLECTED_LIKE} AND date >= ?3 AND date <= ?4"), params![like, campus, from, to])?,
                expenses: sum_i64(&conn, &format!("{EXPENSES_LIKE} AND date >= ?3 AND date <= ?4"), params![like, campus, from, to])?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let mut stmt = conn.prepare(
        "SELECT category, COUNT(*), SUM(amount) FROM expenses WHERE deleted = 0 AND campus_id = ?3 AND date >= ?1 AND date <= ?2
         GROUP BY category ORDER BY SUM(amount) DESC",
    )?;
    let by_category = stmt
        .query_map(params![from, to, campus], |r| Ok(NamedTotal { name: r.get(0)?, count: r.get(1)?, amount: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(IncomeExpense {
        income: months.iter().map(|m| m.collected).sum(),
        expense: months.iter().map(|m| m.expenses).sum(),
        months,
        by_category,
    })
}

// ---------------- activity log ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRow {
    pub id: String,
    pub at: i64,
    pub user_name: String,
    pub campus_name: String,
    pub action: String,
    pub details: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ActivityFilter {
    pub from: String,
    pub to: String,
    pub user_id: String,
    pub campus_id: String,
    pub search: String,
}

#[tauri::command]
pub async fn list_activity(state: State<'_, AppState>, filter: ActivityFilter) -> AppResult<Vec<ActivityRow>> {
    let me = state.require(ADMIN)?;
    let campus_filter = if me.all_campuses() { filter.campus_id.clone() } else { me.home_campus.clone() };
    let conn = state.conn();
    let to_ms = |d: &str, end: bool| -> i64 {
        NaiveDate::parse_from_str(d, "%Y-%m-%d")
            .ok()
            .and_then(|d| if end { d.and_hms_opt(23, 59, 59) } else { d.and_hms_opt(0, 0, 0) })
            .and_then(|dt| dt.and_local_timezone(Local).single())
            .map(|dt| dt.timestamp_millis())
            .unwrap_or(if end { i64::MAX } else { 0 })
    };
    let like = format!("%{}%", filter.search.trim());
    let mut stmt = conn.prepare(
        "SELECT a.id, a.at, a.user_name, COALESCE(c.name, ''), a.action, a.details FROM activity_log a
         LEFT JOIN campuses c ON c.id = a.campus_id
         WHERE a.deleted = 0 AND a.at >= ?1 AND a.at <= ?2 AND (?3 = '' OR a.user_id = ?3) AND (?5 = '' OR a.campus_id = ?5)
           AND (?4 = '%%' OR a.action LIKE ?4 OR a.details LIKE ?4 OR a.user_name LIKE ?4)
         ORDER BY a.at DESC LIMIT 2000",
    )?;
    let rows = stmt
        .query_map(params![to_ms(&filter.from, false), to_ms(&filter.to, true), filter.user_id, like, campus_filter], |r| {
            Ok(ActivityRow { id: r.get(0)?, at: r.get(1)?, user_name: r.get(2)?, campus_name: r.get(3)?, action: r.get(4)?, details: r.get(5)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
