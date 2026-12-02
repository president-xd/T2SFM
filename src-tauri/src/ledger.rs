//! Balances and payment allocation.
//!
//! Payments belong to a student, not to a specific voucher. They are applied to the
//! student's vouchers oldest-first (FIFO), so voucher status (paid / partial / unpaid)
//! is always derived and can never drift out of sync between computers.

use crate::error::AppResult;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceCalc {
    pub id: String,
    pub number: String,
    pub student_id: String,
    pub campus_id: String,
    pub class_id: String,
    pub period: String,
    pub issue_date: String,
    pub due_date: String,
    pub note: String,
    pub created_at: i64,
    pub total: i64,
    pub paid: i64,
    pub balance: i64,
    pub status: String,
    pub overdue: bool,
}

pub fn status_of(total: i64, paid: i64) -> &'static str {
    if paid >= total {
        "paid"
    } else if paid > 0 {
        "partial"
    } else {
        "unpaid"
    }
}

/// Which vouchers to work out.
#[derive(Clone, Copy)]
pub enum Scope<'a> {
    All,
    Campus(&'a str),
    Student(&'a str),
}

impl<'a> Scope<'a> {
    /// (where clause for invoices `i`, where clause for payments, the value)
    fn clauses(&self) -> (&'static str, &'static str, &'a str) {
        match self {
            Scope::All => ("AND ?1 = ''", "AND ?1 = ''", ""),
            Scope::Campus(c) => ("AND i.campus_id = ?1", "AND campus_id = ?1", c),
            Scope::Student(s) => ("AND i.student_id = ?1", "AND student_id = ?1", s),
        }
    }
}

/// All vouchers (optionally for one student) with FIFO-allocated paid amounts.
/// Sorted by student, then oldest first.
pub fn invoice_calcs(conn: &Connection, student_id: Option<&str>) -> AppResult<Vec<InvoiceCalc>> {
    match student_id.filter(|s| !s.is_empty()) {
        Some(s) => invoice_calcs_in(conn, Scope::Student(s)),
        None => invoice_calcs_in(conn, Scope::All),
    }
}

/// Like `invoice_calcs`, limited to one campus or one student. Separate statements per scope so
/// the database uses the matching index instead of reading every voucher of the school.
pub fn invoice_calcs_in(conn: &Connection, scope: Scope) -> AppResult<Vec<InvoiceCalc>> {
    let (inv_where, _, value) = scope.clauses();
    let sql = format!(
        "SELECT i.id, i.number, i.student_id, i.class_id, i.period, i.issue_date, i.due_date, i.note, i.created_at,
                COALESCE(SUM(ii.amount), 0), i.campus_id
         FROM invoices i LEFT JOIN invoice_items ii ON ii.invoice_id = i.id AND ii.deleted = 0
         WHERE i.deleted = 0 {inv_where}
         GROUP BY i.id
         ORDER BY i.student_id, i.period, i.issue_date, i.created_at, i.id"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut list = stmt
        .query_map([value], |r| {
            Ok(InvoiceCalc {
                id: r.get(0)?,
                number: r.get(1)?,
                student_id: r.get(2)?,
                campus_id: r.get(10)?,
                class_id: r.get(3)?,
                period: r.get(4)?,
                issue_date: r.get(5)?,
                due_date: r.get(6)?,
                note: r.get(7)?,
                created_at: r.get(8)?,
                total: r.get(9)?,
                paid: 0,
                balance: 0,
                status: String::new(),
                overdue: false,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let paid = paid_in(conn, scope)?;
    let today = crate::db::today();
    let mut pool: HashMap<String, i64> = HashMap::new();
    for inv in list.iter_mut() {
        let left = pool
            .entry(inv.student_id.clone())
            .or_insert_with(|| *paid.get(&inv.student_id).unwrap_or(&0));
        let take = if inv.total <= 0 { 0 } else { (*left).min(inv.total).max(0) };
        *left -= take;
        inv.paid = take;
        inv.balance = inv.total.max(0) - take;
        inv.status = status_of(inv.total, take).to_string();
        inv.overdue = inv.status != "paid" && inv.due_date.as_str() < today.as_str();
    }
    Ok(list)
}

/// Total non-voided payments per student.
pub fn paid_by_student(conn: &Connection, student_id: Option<&str>) -> AppResult<HashMap<String, i64>> {
    match student_id.filter(|s| !s.is_empty()) {
        Some(s) => paid_in(conn, Scope::Student(s)),
        None => paid_in(conn, Scope::All),
    }
}

pub fn paid_in(conn: &Connection, scope: Scope) -> AppResult<HashMap<String, i64>> {
    let (_, pay_where, value) = scope.clauses();
    let sql = format!("SELECT student_id, SUM(amount) FROM payments WHERE deleted = 0 AND voided = 0 {pay_where} GROUP BY student_id");
    let mut stmt = conn.prepare_cached(&sql)?;
    let map = stmt
        .query_map([value], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Result<HashMap<_, _>, _>>()?;
    Ok(map)
}

/// (billed, paid) per student.
pub fn balances(conn: &Connection) -> AppResult<HashMap<String, (i64, i64)>> {
    balances_in(conn, Scope::All)
}

/// (billed, paid) per student of one campus (or all).
pub fn balances_in(conn: &Connection, scope: Scope) -> AppResult<HashMap<String, (i64, i64)>> {
    let mut map: HashMap<String, (i64, i64)> = HashMap::new();
    let (inv_where, _, value) = scope.clauses();
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT i.student_id, SUM(ii.amount) FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id AND ii.deleted = 0
         WHERE i.deleted = 0 {inv_where} GROUP BY i.student_id"
    ))?;
    for row in stmt.query_map([value], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (sid, billed) = row?;
        map.entry(sid).or_default().0 = billed;
    }
    for (sid, paid) in paid_in(conn, scope)? {
        map.entry(sid).or_default().1 = paid;
    }
    Ok(map)
}

pub fn student_balance(conn: &Connection, student_id: &str) -> AppResult<(i64, i64)> {
    let billed: i64 = conn.query_row(
        "SELECT COALESCE(SUM(ii.amount), 0) FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id AND ii.deleted = 0
         WHERE i.deleted = 0 AND i.student_id = ?1",
        [student_id],
        |r| r.get(0),
    )?;
    let paid: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE deleted = 0 AND voided = 0 AND student_id = ?1",
        [student_id],
        |r| r.get(0),
    )?;
    Ok((billed, paid))
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Allocation {
    /// Empty when the money is an advance (no voucher left to cover).
    pub invoice_id: String,
    pub period: String,
    pub number: String,
    pub amount: i64,
}

/// Which vouchers each payment of a student covered (payments in date order, FIFO).
pub fn payment_allocations(conn: &Connection, student_id: &str) -> AppResult<HashMap<String, Vec<Allocation>>> {
    let invoices = invoice_calcs(conn, Some(student_id))?;
    let mut stmt = conn.prepare(
        "SELECT id, amount FROM payments WHERE deleted = 0 AND voided = 0 AND student_id = ?1 ORDER BY date, created_at, id",
    )?;
    let payments = stmt
        .query_map(params![student_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;

    let mut out: HashMap<String, Vec<Allocation>> = HashMap::new();
    let mut inv_idx = 0usize;
    let mut inv_left: i64 = invoices.first().map(|i| i.total.max(0)).unwrap_or(0);
    for (pid, amount) in payments {
        let mut left = amount;
        let entry = out.entry(pid).or_default();
        while left > 0 {
            while inv_idx < invoices.len() && inv_left <= 0 {
                inv_idx += 1;
                inv_left = invoices.get(inv_idx).map(|i| i.total.max(0)).unwrap_or(0);
            }
            if inv_idx >= invoices.len() {
                entry.push(Allocation { invoice_id: String::new(), period: String::new(), number: String::new(), amount: left });
                break;
            }
            let take = left.min(inv_left);
            let inv = &invoices[inv_idx];
            entry.push(Allocation { invoice_id: inv.id.clone(), period: inv.period.clone(), number: inv.number.clone(), amount: take });
            left -= take;
            inv_left -= take;
        }
    }
    Ok(out)
}

pub fn period_label(period: &str) -> String {
    let mut parts = period.split('-');
    let y = parts.next().unwrap_or("");
    let m = parts.next().and_then(|m| m.parse::<usize>().ok()).unwrap_or(0);
    const M: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    if (1..=12).contains(&m) {
        format!("{} {}", M[m - 1], y)
    } else {
        period.to_string()
    }
}
