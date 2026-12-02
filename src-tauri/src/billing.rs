//! Fee vouchers (invoices), extra charges, and the student account statement.

use crate::academics::{fee_heads, fee_structure};
use crate::db::{device_code, log, new_id, now_ms, soft_delete, today};
use crate::error::{bail, AppResult};
use crate::ledger::{self, period_label, InvoiceCalc};
use crate::payments::{query_payments, PaymentFilter, PaymentRow};
use crate::settings;
use crate::state::{AppState, ACCOUNTANT, ADMIN, VIEWER};
use crate::students::{load_student, Student};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

fn valid_period(p: &str) -> AppResult<u32> {
    let parts: Vec<&str> = p.split('-').collect();
    if parts.len() == 2 && parts[0].len() == 4 && parts[0].parse::<u32>().is_ok() {
        if let Ok(m) = parts[1].parse::<u32>() {
            if (1..=12).contains(&m) && parts[1].len() == 2 {
                return Ok(m);
            }
        }
    }
    bail!("Invalid month '{p}'. Expected YYYY-MM.");
}

/// Voucher ids are deterministic per student and month, so two computers generating the same
/// month's vouchers offline end up with the same voucher instead of a duplicate.
pub fn monthly_invoice_id(student_id: &str, period: &str) -> String {
    format!("inv:{student_id}:{period}")
}

fn invoice_number(period: &str, s: &Student, suffix: &str) -> String {
    let yymm = period.replace('-', "");
    let yymm = yymm.get(2..).unwrap_or(&yymm);
    let who = if s.admission_no.trim().is_empty() { s.id.get(..6).unwrap_or(&s.id).to_uppercase() } else { s.admission_no.trim().to_string() };
    format!("{yymm}-{who}{suffix}")
}

fn one() -> u32 {
    1
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GenerateInput {
    /// First month, YYYY-MM.
    pub period: String,
    /// How many months from `period` (1 to 12).
    #[serde(default = "one")]
    pub months: u32,
    /// Empty = all classes.
    pub class_ids: Vec<String>,
    /// Only these students (for one person). Empty = everyone in the chosen classes.
    #[serde(default)]
    pub student_ids: Vec<String>,
    /// Issue and due date of the first month.
    pub issue_date: String,
    pub due_date: String,
    /// Due day for the later months (0 = the school's usual due day).
    #[serde(default)]
    pub due_day: u32,
    pub note: String,
    pub dry_run: bool,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MonthResult {
    pub period: String,
    pub created: i64,
    pub amount: i64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GenerateResult {
    pub created: i64,
    pub skipped_existing: i64,
    pub skipped_empty: i64,
    /// Student-months before the student's fee start month.
    pub skipped_not_started: i64,
    pub total_amount: i64,
    pub students: i64,
    pub months: Vec<MonthResult>,
    /// Vouchers made in this run (empty for a dry run), for printing.
    pub invoice_ids: Vec<String>,
}

pub fn add_months(period: &str, n: u32) -> String {
    let y: i32 = period[..4].parse().unwrap_or(2000);
    let m: i32 = period[5..7].parse().unwrap_or(1);
    let total = y * 12 + (m - 1) + n as i32;
    format!("{:04}-{:02}", total / 12, total % 12 + 1)
}

fn days_in_month(period: &str) -> u32 {
    let y: i32 = period[..4].parse().unwrap_or(2000);
    let m: u32 = period[5..7].parse().unwrap_or(1);
    let next = if m == 12 { chrono::NaiveDate::from_ymd_opt(y + 1, 1, 1) } else { chrono::NaiveDate::from_ymd_opt(y, m + 1, 1) };
    next.and_then(|d| d.pred_opt()).map(|d| chrono::Datelike::day(&d)).unwrap_or(28)
}

#[tauri::command]
pub async fn generate_vouchers(state: State<'_, AppState>, input: GenerateInput) -> AppResult<GenerateResult> {
    let me = state.require(ACCOUNTANT)?;
    valid_period(&input.period)?;
    if !(1..=12).contains(&input.months) {
        bail!("Vouchers can be made for 1 to 12 months at a time.");
    }
    if input.due_date.is_empty() || input.issue_date.is_empty() {
        bail!("Issue date and due date are required.");
    }
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let result = generate_inner(&tx, &input, &me.id, &me.campus_id)?;
    if !input.dry_run {
        let span = if input.months == 1 {
            period_label(&input.period)
        } else {
            format!("{} to {}", period_label(&input.period), period_label(&add_months(&input.period, input.months - 1)))
        };
        log(&tx, &me, "Generated fee vouchers", &format!("{span}: {} voucher(s)", result.created))?;
        tx.commit()?;
        drop(conn);
        state.sync.notify_change();
    }
    Ok(result)
}

pub fn generate_inner(conn: &Connection, input: &GenerateInput, user_id: &str, campus_id: &str) -> AppResult<GenerateResult> {
    let heads = fee_heads(conn, campus_id)?;
    let mut class_amounts: HashMap<(String, String), i64> = HashMap::new();
    for cf in fee_structure(conn, campus_id)? {
        class_amounts.insert((cf.class_id, cf.fee_head_id), cf.amount);
    }
    let own_fees = crate::fees::campus_fee_map(conn, campus_id)?;
    let students: Vec<Student> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT {} FROM students WHERE deleted = 0 AND status = 'active' AND campus_id = ?1 ORDER BY name",
            crate::students::STUDENT_COLS
        ))?;
        let v = stmt.query_map([campus_id], crate::students::student_from_row)?.collect::<Result<Vec<_>, _>>()?;
        v
    };
    let chosen: Vec<&Student> = students
        .iter()
        .filter(|s| input.student_ids.is_empty() || input.student_ids.contains(&s.id))
        .filter(|s| !input.student_ids.is_empty() || input.class_ids.is_empty() || input.class_ids.contains(&s.class_id))
        .collect();

    // Everything below is read once, so making a year of vouchers for thousands of students stays fast.
    let mut conc: HashMap<String, HashMap<String, (String, i64, String)>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT c.student_id, c.fee_head_id, c.kind, c.value, c.reason FROM concessions c JOIN students s ON s.id = c.student_id
             WHERE c.deleted = 0 AND c.value > 0 AND s.campus_id = ?1",
        )?;
        for r in stmt.query_map([campus_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, String>(4)?))
        })? {
            let (sid, head, kind, value, reason) = r?;
            conc.entry(sid).or_default().insert(head, (kind, value, reason));
        }
    }
    let mut pending: HashMap<String, Vec<(String, String, String, i64)>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT c.student_id, c.id, c.fee_head_id, c.description, c.amount FROM charges c JOIN students s ON s.id = c.student_id
             WHERE c.deleted = 0 AND c.invoice_id = '' AND s.campus_id = ?1 ORDER BY c.created_at",
        )?;
        for r in stmt.query_map([campus_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?))
        })? {
            let (sid, id, head, desc, amount) = r?;
            pending.entry(sid).or_default().push((id, head, desc, amount));
        }
    }
    let mut existing: HashMap<String, i64> = HashMap::new();
    {
        let last = add_months(&input.period, input.months - 1);
        let mut stmt = conn.prepare("SELECT id, deleted FROM invoices WHERE campus_id = ?1 AND period >= ?2 AND period <= ?3")?;
        for r in stmt.query_map(params![campus_id, input.period, last], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (id, deleted) = r?;
            existing.insert(id, deleted);
        }
    }
    let due_day = if input.due_day > 0 { input.due_day } else { settings::get_i64(conn, "voucher_due_day")?.clamp(1, 28) as u32 };

    let now = now_ms();
    let mut res = GenerateResult { students: chosen.len() as i64, ..Default::default() };
    let mut ins_inv = conn.prepare_cached(
        "INSERT INTO invoices (id, number, student_id, class_id, period, issue_date, due_date, note, created_by, created_at, updated_at, campus_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET number = excluded.number, class_id = excluded.class_id, issue_date = excluded.issue_date,
            due_date = excluded.due_date, note = excluded.note, created_by = excluded.created_by, deleted = 0,
            updated_at = MAX(excluded.updated_at, invoices.updated_at + 1)",
    )?;
    let mut clear_items =
        conn.prepare_cached("UPDATE invoice_items SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE invoice_id = ?2 AND deleted = 0")?;
    let mut ins_item = conn.prepare_cached(
        "INSERT INTO invoice_items (id, invoice_id, fee_head_id, description, amount, kind, sort_order, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
         ON CONFLICT(id) DO UPDATE SET description = excluded.description, amount = excluded.amount, kind = excluded.kind,
            sort_order = excluded.sort_order, deleted = 0, updated_at = MAX(excluded.updated_at, invoice_items.updated_at + 1)",
    )?;
    let mut bill_charge = conn.prepare_cached("UPDATE charges SET invoice_id = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3")?;

    for i in 0..input.months {
        let period = add_months(&input.period, i);
        let month: u32 = period[5..7].parse().unwrap_or(1);
        let (issue_date, due_date) = if i == 0 {
            (input.issue_date.clone(), input.due_date.clone())
        } else {
            (format!("{period}-01"), format!("{period}-{:02}", due_day.min(days_in_month(&period))))
        };
        let mut month_res = MonthResult { period: period.clone(), ..Default::default() };
        for s in &chosen {
            if !s.fee_start.is_empty() && period.as_str() < s.fee_start.as_str() {
                res.skipped_not_started += 1;
                continue;
            }
            let inv_id = monthly_invoice_id(&s.id, &period);
            if existing.get(&inv_id) == Some(&0) {
                res.skipped_existing += 1;
                continue;
            }
            let mut items: Vec<(String, String, String, i64, &str)> = Vec::new(); // (item id, head id, description, amount, kind)
            let my_conc = conc.get(&s.id);
            for h in heads.iter().filter(|h| h.applies_in(month)) {
                // The student's own fee if one is set, otherwise what the class charges.
                let amount = own_fees
                    .get(&(s.id.clone(), h.id.clone()))
                    .or_else(|| class_amounts.get(&(s.class_id.clone(), h.id.clone())))
                    .copied()
                    .unwrap_or(0);
                if amount <= 0 {
                    continue;
                }
                items.push((format!("{inv_id}:{}", h.id), h.id.clone(), h.name.clone(), amount, "fee"));
                if let Some((kind, value, reason)) = my_conc.and_then(|c| c.get(&h.id)) {
                    let off = if kind == "percent" { amount * (*value).min(100) / 100 } else { (*value).min(amount) };
                    if off > 0 {
                        let label =
                            if reason.is_empty() { format!("Concession: {}", h.name) } else { format!("Concession: {} ({reason})", h.name) };
                        items.push((format!("{inv_id}:{}:c", h.id), h.id.clone(), label, -off, "discount"));
                    }
                }
            }
            // One-time charges go on the first voucher made for the student.
            let charges = pending.remove(&s.id).unwrap_or_default();
            for (cid, head, desc, amount) in &charges {
                items.push((format!("{inv_id}:ch:{cid}"), head.clone(), desc.clone(), *amount, "charge"));
            }
            if items.is_empty() {
                res.skipped_empty += 1;
                continue;
            }
            let total: i64 = items.iter().map(|i| i.3).sum();
            res.created += 1;
            res.total_amount += total;
            month_res.created += 1;
            month_res.amount += total;
            if input.dry_run {
                continue;
            }
            ins_inv.execute(params![
                inv_id,
                invoice_number(&period, s, ""),
                s.id,
                s.class_id,
                period,
                issue_date,
                due_date,
                input.note.trim(),
                user_id,
                now,
                campus_id
            ])?;
            // A voucher made again after deletion must not keep its old lines.
            if existing.contains_key(&inv_id) {
                clear_items.execute(params![now, inv_id])?;
            }
            for (order, (item_id, head, desc, amount, kind)) in items.iter().enumerate() {
                ins_item.execute(params![item_id, inv_id, head, desc, amount, kind, order as i64, now])?;
            }
            for (cid, ..) in &charges {
                bill_charge.execute(params![inv_id, now, cid])?;
            }
            res.invoice_ids.push(inv_id);
        }
        res.months.push(month_res);
    }
    Ok(res)
}

// ---------------- listing ----------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceRow {
    #[serde(flatten)]
    pub calc: InvoiceCalc,
    pub student_name: String,
    pub father_name: String,
    pub admission_no: String,
    pub phone: String,
    pub class_name: String,
    pub section: String,
    pub period_label: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InvoiceFilter {
    pub period: String,
    pub class_id: String,
    /// "" | paid | unpaid (= unpaid + partial) | partial | overdue
    pub status: String,
    pub search: String,
    pub student_id: String,
    pub campus_id: String,
    /// Administrators of all campuses: list every campus.
    pub all_campuses: bool,
}

pub fn query_invoices(conn: &Connection, f: &InvoiceFilter) -> AppResult<Vec<InvoiceRow>> {
    let scope = if !f.student_id.is_empty() {
        ledger::Scope::Student(&f.student_id)
    } else if !f.campus_id.is_empty() {
        ledger::Scope::Campus(&f.campus_id)
    } else {
        ledger::Scope::All
    };
    let calcs = ledger::invoice_calcs_in(conn, scope)?;
    let mut students: HashMap<String, (String, String, String, String, String)> = HashMap::new();
    {
        // One student's vouchers (every payment looks these up) must not read the whole school.
        let mut stmt = conn.prepare_cached(
            "SELECT id, name, father_name, admission_no, phone, section FROM students WHERE (?1 = '' OR id = ?1) AND (?2 = '' OR campus_id = ?2)",
        )?;
        for r in stmt.query_map(params![f.student_id, f.campus_id], |r| {
            Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
        })? {
            let (id, v) = r?;
            students.insert(id, v);
        }
    }
    let classes: HashMap<String, String> = {
        let mut stmt = conn.prepare("SELECT id, name FROM classes")?;
        let m = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<HashMap<_, _>, _>>()?;
        m
    };
    let q = f.search.trim().to_lowercase();
    let mut out: Vec<InvoiceRow> = calcs
        .into_iter()
        .filter(|c| f.campus_id.is_empty() || c.campus_id == f.campus_id)
        .filter(|c| f.period.is_empty() || c.period == f.period)
        .filter(|c| f.class_id.is_empty() || c.class_id == f.class_id)
        .filter(|c| match f.status.as_str() {
            "" => true,
            "unpaid" => c.status != "paid",
            "overdue" => c.overdue,
            s => c.status == s,
        })
        .filter_map(|c| {
            let (name, father, adm, phone, section) = students.get(&c.student_id).cloned().unwrap_or_default();
            if !q.is_empty()
                && !name.to_lowercase().contains(&q)
                && !adm.to_lowercase().contains(&q)
                && !c.number.to_lowercase().contains(&q)
                && !father.to_lowercase().contains(&q)
            {
                return None;
            }
            Some(InvoiceRow {
                class_name: classes.get(&c.class_id).cloned().unwrap_or_default(),
                period_label: period_label(&c.period),
                calc: c,
                student_name: name,
                father_name: father,
                admission_no: adm,
                phone,
                section,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        b.calc.period.cmp(&a.calc.period).then_with(|| a.class_name.cmp(&b.class_name)).then_with(|| a.student_name.cmp(&b.student_name))
    });
    Ok(out)
}

#[tauri::command]
pub async fn list_invoices(state: State<'_, AppState>, filter: InvoiceFilter) -> AppResult<Vec<InvoiceRow>> {
    let me = state.require(VIEWER)?;
    let campus_id = if filter.all_campuses && me.all_campuses() { String::new() } else { me.campus_id.clone() };
    query_invoices(&state.conn(), &InvoiceFilter { campus_id, ..filter })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceItem {
    pub id: String,
    pub fee_head_id: String,
    pub description: String,
    pub amount: i64,
    pub kind: String,
}

pub fn invoice_items(conn: &Connection, invoice_id: &str) -> AppResult<Vec<InvoiceItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, fee_head_id, description, amount, kind FROM invoice_items WHERE invoice_id = ?1 AND deleted = 0 ORDER BY sort_order, created_at",
    )?;
    let v = stmt
        .query_map([invoice_id], |r| {
            Ok(InvoiceItem { id: r.get(0)?, fee_head_id: r.get(1)?, description: r.get(2)?, amount: r.get(3)?, kind: r.get(4)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(v)
}

// ---------------- voucher printing ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoucherDoc {
    pub invoice: InvoiceRow,
    pub items: Vec<InvoiceItem>,
    pub student: Student,
    /// Unpaid amount from earlier vouchers (negative = advance in hand).
    pub previous_balance: i64,
    pub payable: i64,
    pub late_fee: i64,
    pub late_fee_mode: String,
    /// Where parents can pay (the voucher's campus).
    pub bank_accounts: Vec<crate::bank::BankAccount>,
    /// The voucher's campus (name and address for the header).
    pub campus: crate::auth::Campus,
}

#[tauri::command]
pub async fn voucher_docs(state: State<'_, AppState>, invoice_ids: Vec<String>) -> AppResult<Vec<VoucherDoc>> {
    state.require(VIEWER)?;
    let conn = state.conn();
    let s = settings::load(&conn)?;
    let late_mode = s["late_fee_mode"].clone();
    let late_amount: i64 = s["late_fee_amount"].parse().unwrap_or(0);
    let mut docs = Vec::new();
    let mut by_student: HashMap<String, Vec<InvoiceRow>> = HashMap::new();
    for id in &invoice_ids {
        let sid: Option<String> = conn.query_row("SELECT student_id FROM invoices WHERE id = ?1 AND deleted = 0", [id], |r| r.get(0)).optional()?;
        let Some(sid) = sid else { continue };
        if !by_student.contains_key(&sid) {
            let rows = query_invoices(&conn, &InvoiceFilter { student_id: sid.clone(), ..Default::default() })?;
            by_student.insert(sid.clone(), rows);
        }
        let all = &by_student[&sid];
        // query_invoices sorts newest first; walk oldest-first for the running total.
        let mut ordered: Vec<&InvoiceRow> = all.iter().collect();
        ordered.sort_by(|a, b| a.calc.period.cmp(&b.calc.period).then(a.calc.issue_date.cmp(&b.calc.issue_date)).then(a.calc.created_at.cmp(&b.calc.created_at)));
        let Some(pos) = ordered.iter().position(|r| &r.calc.id == id) else { continue };
        let billed_before: i64 = ordered[..pos].iter().map(|r| r.calc.total).sum();
        let (_, paid_total) = ledger::student_balance(&conn, &sid)?;
        let this = ordered[pos].clone();
        let previous_balance = billed_before - paid_total;
        let payable = (this.calc.total + previous_balance).max(0);
        let bank_accounts = crate::bank::accounts_for_campus(&conn, &this.calc.campus_id, true)?;
        let campus = crate::auth::campus(&conn, &this.calc.campus_id).unwrap_or_default();
        docs.push(VoucherDoc {
            campus,
            bank_accounts,
            items: invoice_items(&conn, id)?,
            student: load_student(&conn, &sid)?,
            previous_balance,
            payable,
            late_fee: late_amount,
            late_fee_mode: late_mode.clone(),
            invoice: this,
        });
    }
    Ok(docs)
}

#[tauri::command]
pub async fn get_invoice_items(state: State<'_, AppState>, invoice_id: String) -> AppResult<Vec<InvoiceItem>> {
    state.require(VIEWER)?;
    invoice_items(&state.conn(), &invoice_id)
}

pub fn delete_invoice_inner(conn: &Connection, id: &str) -> AppResult<()> {
    let now = now_ms();
    soft_delete(conn, "invoices", id)?;
    conn.execute(
        "UPDATE invoice_items SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE invoice_id = ?2 AND deleted = 0",
        params![now, id],
    )?;
    // Extra charges that were on this voucher go back to "pending".
    conn.execute(
        "UPDATE charges SET invoice_id = '', updated_at = MAX(?1, updated_at + 1) WHERE invoice_id = ?2 AND deleted = 0",
        params![now, id],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn delete_invoice(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    let mut conn = state.conn();
    let (number, period, student): (String, String, String) = conn.query_row(
        "SELECT i.number, i.period, COALESCE(s.name, '') FROM invoices i LEFT JOIN students s ON s.id = i.student_id WHERE i.id = ?1",
        [&id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let tx = conn.transaction()?;
    delete_invoice_inner(&tx, &id)?;
    log(&tx, &me, "Deleted fee voucher", &format!("{number}, {}, {student}", period_label(&period)))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- extra charges ----------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChargeInput {
    pub student_ids: Vec<String>,
    pub fee_head_id: String,
    pub description: String,
    pub amount: i64,
    /// true = issue a separate voucher right now; false = add to the next monthly voucher.
    pub bill_now: bool,
    pub due_date: String,
}

#[tauri::command]
pub async fn add_charges(state: State<'_, AppState>, input: ChargeInput) -> AppResult<i64> {
    let me = state.require(ACCOUNTANT)?;
    if input.amount <= 0 {
        bail!("Amount must be greater than zero.");
    }
    if input.description.trim().is_empty() {
        bail!("Please enter a description.");
    }
    if input.student_ids.is_empty() {
        bail!("No students selected.");
    }
    if input.bill_now && input.due_date.is_empty() {
        bail!("Please set a due date.");
    }
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    let period = chrono::Local::now().format("%Y-%m").to_string();
    let mut n = 0;
    for sid in &input.student_ids {
        let s = load_student(&tx, sid)?;
        let cid = new_id();
        let mut invoice_id = String::new();
        if input.bill_now {
            invoice_id = format!("inv:{}", new_id());
            let extra: i64 = tx.query_row(
                "SELECT COUNT(*) FROM invoices WHERE student_id = ?1 AND period = ?2 AND id <> ?3",
                params![sid, period, monthly_invoice_id(sid, &period)],
                |r| r.get(0),
            )?;
            let number = invoice_number(&period, &s, &format!("-X{}{}", device_code(&tx)?, extra + 1));
            tx.execute(
                "INSERT INTO invoices (id, number, student_id, class_id, period, issue_date, due_date, note, created_by, created_at, updated_at, campus_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '', ?8, ?9, ?9, ?10)",
                params![invoice_id, number, sid, s.class_id, period, today(), input.due_date, me.id, now, s.campus_id],
            )?;
            tx.execute(
                "INSERT INTO invoice_items (id, invoice_id, fee_head_id, description, amount, kind, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'charge', 0, ?6, ?6)",
                params![format!("{invoice_id}:ch:{cid}"), invoice_id, input.fee_head_id, input.description.trim(), input.amount, now],
            )?;
        }
        tx.execute(
            "INSERT INTO charges (id, student_id, fee_head_id, description, amount, invoice_id, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![cid, sid, input.fee_head_id, input.description.trim(), input.amount, invoice_id, me.id, now],
        )?;
        n += 1;
    }
    log(&tx, &me, "Added extra charge",
        &format!("{} for {} student(s){}", input.description.trim(), n, if input.bill_now { ", voucher issued now" } else { ", added to next voucher" }),
    )?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(n)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Charge {
    pub id: String,
    pub description: String,
    pub amount: i64,
    pub invoice_id: String,
    pub created_at: i64,
}

#[tauri::command]
pub async fn delete_charge(state: State<'_, AppState>, id: String) -> AppResult<()> {
    let me = state.require(ACCOUNTANT)?;
    let conn = state.conn();
    let (desc, inv): (String, String) =
        conn.query_row("SELECT description, invoice_id FROM charges WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if !inv.is_empty() {
        bail!("This charge is already on a voucher. Delete the voucher instead.");
    }
    soft_delete(&conn, "charges", &id)?;
    log(&conn, &me, "Removed pending charge", &desc)?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- student account ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    pub date: String,
    pub kind: String,
    pub reference: String,
    pub description: String,
    pub debit: i64,
    pub credit: i64,
    pub balance: i64,
    pub ref_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudentAccount {
    pub invoices: Vec<InvoiceRow>,
    pub payments: Vec<PaymentRow>,
    pub pending_charges: Vec<Charge>,
    pub ledger: Vec<LedgerEntry>,
    pub billed: i64,
    pub paid: i64,
    pub balance: i64,
}

pub fn student_account_inner(conn: &Connection, student_id: &str) -> AppResult<StudentAccount> {
    let invoices = query_invoices(conn, &InvoiceFilter { student_id: student_id.into(), ..Default::default() })?;
    let payments = query_payments(conn, &PaymentFilter { student_id: student_id.into(), include_voided: true, ..Default::default() })?;
    let pending_charges = {
        let mut stmt = conn.prepare(
            "SELECT id, description, amount, invoice_id, created_at FROM charges WHERE student_id = ?1 AND deleted = 0 AND invoice_id = '' ORDER BY created_at",
        )?;
        let v = stmt
            .query_map([student_id], |r| {
                Ok(Charge { id: r.get(0)?, description: r.get(1)?, amount: r.get(2)?, invoice_id: r.get(3)?, created_at: r.get(4)? })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        v
    };

    // Chronological statement with running balance.
    let mut events: Vec<(String, i64, LedgerEntry)> = Vec::new();
    for inv in &invoices {
        events.push((
            inv.calc.issue_date.clone(),
            inv.calc.created_at,
            LedgerEntry {
                date: inv.calc.issue_date.clone(),
                kind: "voucher".into(),
                reference: inv.calc.number.clone(),
                description: format!("Fee voucher for {}", inv.period_label),
                debit: inv.calc.total,
                credit: 0,
                balance: 0,
                ref_id: inv.calc.id.clone(),
            },
        ));
    }
    for p in payments.iter().filter(|p| !p.voided) {
        events.push((
            p.date.clone(),
            p.created_at,
            LedgerEntry {
                date: p.date.clone(),
                kind: "payment".into(),
                reference: p.receipt_no.clone(),
                description: format!("Payment received ({})", p.method),
                debit: 0,
                credit: p.amount,
                balance: 0,
                ref_id: p.id.clone(),
            },
        ));
    }
    events.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    let mut running = 0;
    let ledger = events
        .into_iter()
        .map(|(_, _, mut e)| {
            running += e.debit - e.credit;
            e.balance = running;
            e
        })
        .collect();
    let (billed, paid) = ledger::student_balance(conn, student_id)?;
    Ok(StudentAccount { invoices, payments, pending_charges, ledger, billed, paid, balance: billed - paid })
}

#[tauri::command]
pub async fn student_account(state: State<'_, AppState>, student_id: String) -> AppResult<StudentAccount> {
    state.require(VIEWER)?;
    student_account_inner(&state.conn(), &student_id)
}
