use crate::billing::{query_invoices, InvoiceFilter, InvoiceRow};
use crate::db::{device_code, log, new_id, now_ms, today};
use crate::error::{bail, AppResult};
use crate::ledger::{self, period_label, Allocation};
use crate::settings;
use crate::state::{AppState, ACCOUNTANT, ADMIN, VIEWER};
use crate::students::{class_name, load_student, Student};
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PaymentRow {
    pub id: String,
    pub receipt_no: String,
    pub date: String,
    pub student_id: String,
    pub student_name: String,
    pub father_name: String,
    pub admission_no: String,
    pub class_id: String,
    pub class_name: String,
    pub section: String,
    pub amount: i64,
    pub method: String,
    pub reference: String,
    pub note: String,
    pub received_by: String,
    pub received_by_name: String,
    pub voided: bool,
    pub void_reason: String,
    pub created_at: i64,
    pub bank_account_id: String,
    /// e.g. "Meezan Bank, 0123..." when paid into a school bank account.
    pub bank_label: String,
    /// A screenshot or slip is attached.
    pub has_proof: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PaymentFilter {
    pub from: String,
    pub to: String,
    pub method: String,
    pub user_id: String,
    pub class_id: String,
    pub search: String,
    pub student_id: String,
    pub include_voided: bool,
    pub limit: i64,
    pub id: String,
    pub campus_id: String,
}

pub fn query_payments(conn: &Connection, f: &PaymentFilter) -> AppResult<Vec<PaymentRow>> {
    // Only the filters in use go into the query, so the database can use its indexes
    // (one student's payments, one month's payments) instead of reading every payment.
    let mut clauses: Vec<&str> = vec!["p.deleted = 0"];
    let mut values: Vec<String> = Vec::new();
    let mut add = |clause: &'static str, value: &str| {
        if !value.is_empty() {
            clauses.push(clause);
            values.push(value.to_string());
        }
    };
    add("p.id = ?", &f.id);
    add("p.student_id = ?", &f.student_id);
    add("p.campus_id = ?", &f.campus_id);
    add("p.date >= ?", &f.from);
    add("p.date <= ?", &f.to);
    add("p.method = ?", &f.method);
    add("p.received_by = ?", &f.user_id);
    add("s.class_id = ?", &f.class_id);
    let search = f.search.trim();
    if !search.is_empty() {
        clauses.push("(s.name LIKE ? OR s.admission_no LIKE ? OR p.receipt_no LIKE ? OR p.reference LIKE ? OR s.father_name LIKE ?)");
        for _ in 0..5 {
            values.push(format!("%{search}%"));
        }
    }
    if !f.include_voided {
        clauses.push("p.voided = 0");
    }
    let limit = if f.limit > 0 { format!(" LIMIT {}", f.limit) } else { String::new() };
    let sql = format!(
        "SELECT p.id, p.receipt_no, p.date, p.student_id, COALESCE(s.name, ''), COALESCE(s.father_name, ''), COALESCE(s.admission_no, ''),
                COALESCE(s.class_id, ''), COALESCE(c.name, ''), COALESCE(s.section, ''), p.amount, p.method, p.reference, p.note,
                p.received_by, COALESCE(u.full_name, ''), p.voided, p.void_reason, p.created_at,
                p.bank_account_id, COALESCE(b.bank_name || ', ' || b.account_number, ''),
                EXISTS(SELECT 1 FROM attachments a WHERE a.payment_id = p.id AND a.deleted = 0)
         FROM payments p
         LEFT JOIN bank_accounts b ON b.id = p.bank_account_id
         LEFT JOIN students s ON s.id = p.student_id
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN users u ON u.id = p.received_by
         WHERE {}
         ORDER BY p.date DESC, p.created_at DESC{limit}",
        clauses.join(" AND ")
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt
        .query_map(
            rusqlite::params_from_iter(values.iter()),
            |r| {
                Ok(PaymentRow {
                    id: r.get(0)?,
                    receipt_no: r.get(1)?,
                    date: r.get(2)?,
                    student_id: r.get(3)?,
                    student_name: r.get(4)?,
                    father_name: r.get(5)?,
                    admission_no: r.get(6)?,
                    class_id: r.get(7)?,
                    class_name: r.get(8)?,
                    section: r.get(9)?,
                    amount: r.get(10)?,
                    method: r.get(11)?,
                    reference: r.get(12)?,
                    note: r.get(13)?,
                    received_by: r.get(14)?,
                    received_by_name: r.get(15)?,
                    voided: r.get::<_, i64>(16)? == 1,
                    void_reason: r.get(17)?,
                    created_at: r.get(18)?,
                    bank_account_id: r.get(19)?,
                    bank_label: r.get(20)?,
                    has_proof: r.get::<_, i64>(21)? == 1,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn list_payments(state: State<'_, AppState>, filter: PaymentFilter) -> AppResult<Vec<PaymentRow>> {
    let me = state.require(VIEWER)?;
    query_payments(&state.conn(), &PaymentFilter { campus_id: me.campus_id, ..filter })
}

// ---------------- collection ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FineLine {
    pub invoice_id: String,
    pub period_label: String,
    pub days_late: i64,
    pub amount: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectInfo {
    pub student: Student,
    pub class_name: String,
    pub open_invoices: Vec<InvoiceRow>,
    pub billed: i64,
    pub paid: i64,
    pub balance: i64,
    pub suggested_fine: i64,
    pub fine_lines: Vec<FineLine>,
    pub recent_payments: Vec<PaymentRow>,
}

fn fine_lines(conn: &Connection, open: &[InvoiceRow]) -> AppResult<Vec<FineLine>> {
    let mode = settings::get(conn, "late_fee_mode")?;
    let amount = settings::get_i64(conn, "late_fee_amount")?;
    let max = settings::get_i64(conn, "late_fee_max")?;
    if mode == "none" || amount <= 0 {
        return Ok(vec![]);
    }
    let today = NaiveDate::parse_from_str(&today(), "%Y-%m-%d").unwrap_or_default();
    let mut out = Vec::new();
    for inv in open.iter().filter(|i| i.calc.overdue) {
        let already: i64 = conn.query_row(
            "SELECT COUNT(*) FROM invoice_items WHERE invoice_id = ?1 AND kind = 'fine' AND deleted = 0",
            [&inv.calc.id],
            |r| r.get(0),
        )?;
        if already > 0 {
            continue;
        }
        let due = NaiveDate::parse_from_str(&inv.calc.due_date, "%Y-%m-%d").unwrap_or(today);
        let days = (today - due).num_days().max(0);
        let mut fine = if mode == "per_day" { days * amount } else { amount };
        if max > 0 {
            fine = fine.min(max);
        }
        out.push(FineLine { invoice_id: inv.calc.id.clone(), period_label: inv.period_label.clone(), days_late: days, amount: fine });
    }
    Ok(out)
}

pub fn collect_info_inner(conn: &Connection, student_id: &str) -> AppResult<CollectInfo> {
    let student = load_student(conn, student_id)?;
    let mut open: Vec<InvoiceRow> = query_invoices(conn, &InvoiceFilter { student_id: student_id.into(), ..Default::default() })?
        .into_iter()
        .filter(|i| i.calc.status != "paid")
        .collect();
    open.sort_by(|a, b| a.calc.period.cmp(&b.calc.period).then(a.calc.created_at.cmp(&b.calc.created_at)));
    let fines = fine_lines(conn, &open)?;
    let (billed, paid) = ledger::student_balance(conn, student_id)?;
    let recent = query_payments(conn, &PaymentFilter { student_id: student_id.into(), limit: 5, ..Default::default() })?;
    Ok(CollectInfo {
        class_name: class_name(conn, &student.class_id)?,
        student,
        open_invoices: open,
        billed,
        paid,
        balance: billed - paid,
        suggested_fine: fines.iter().map(|f| f.amount).sum(),
        fine_lines: fines,
        recent_payments: recent,
    })
}

#[tauri::command]
pub async fn collect_info(state: State<'_, AppState>, student_id: String) -> AppResult<CollectInfo> {
    state.require(VIEWER)?;
    collect_info_inner(&state.conn(), &student_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectInput {
    pub student_id: String,
    pub amount: i64,
    pub date: String,
    pub method: String,
    pub reference: String,
    pub note: String,
    pub discount: i64,
    pub discount_reason: String,
    pub fine: i64,
    /// Overdue vouchers the fine suggestion covered; they are marked so the fine is not suggested again.
    pub fine_invoice_ids: Vec<String>,
    /// School bank account the money was paid into (bank transfers).
    #[serde(default)]
    pub bank_account_id: String,
    /// Screenshot or bank slip sent by the parent.
    #[serde(default)]
    pub proof: Option<crate::attachments::ProofInput>,
}

/// Record a payment (and any fine / discount). Returns the payment id, or None when only a
/// discount was given and no money was received.
pub fn collect_inner(conn: &Connection, input: &CollectInput, user_id: &str) -> AppResult<Option<String>> {
    if input.amount < 0 || input.discount < 0 || input.fine < 0 {
        bail!("Amounts cannot be negative.");
    }
    if input.amount == 0 && input.discount == 0 && input.fine == 0 {
        bail!("Please enter the amount received.");
    }
    if NaiveDate::parse_from_str(&input.date, "%Y-%m-%d").is_err() {
        bail!("Please enter a valid payment date.");
    }
    let student = load_student(conn, &input.student_id)?;
    let now = now_ms();

    // Oldest unpaid voucher gets the fine / discount lines (only looked up when there are any).
    let target = if input.fine > 0 || input.discount > 0 || !input.fine_invoice_ids.is_empty() {
        let mut open: Vec<InvoiceRow> = query_invoices(conn, &InvoiceFilter { student_id: student.id.clone(), ..Default::default() })?
            .into_iter()
            .filter(|i| i.calc.status != "paid")
            .collect();
        open.sort_by(|a, b| a.calc.period.cmp(&b.calc.period).then(a.calc.created_at.cmp(&b.calc.created_at)));
        match open.first() {
            Some(i) => Some(i.calc.id.clone()),
            None => conn
                .query_row(
                    "SELECT id FROM invoices WHERE student_id = ?1 AND deleted = 0 ORDER BY period DESC, created_at DESC LIMIT 1",
                    [&student.id],
                    |r| r.get::<_, String>(0),
                )
                .ok(),
        }
    } else {
        None
    };
    let add_item = |invoice_id: &str, desc: &str, amount: i64, kind: &str| -> AppResult<()> {
        conn.execute(
            "INSERT INTO invoice_items (id, invoice_id, fee_head_id, description, amount, kind, sort_order, created_at, updated_at)
             VALUES (?1, ?2, '', ?3, ?4, ?5, 100, ?6, ?6)",
            params![new_id(), invoice_id, desc, amount, kind, now],
        )?;
        Ok(())
    };

    if !input.fine_invoice_ids.is_empty() || input.fine > 0 {
        let ids: Vec<String> = if input.fine_invoice_ids.is_empty() { target.clone().into_iter().collect() } else { input.fine_invoice_ids.clone() };
        if ids.is_empty() {
            bail!("There is no voucher to add the fine to.");
        }
        for (i, inv) in ids.iter().enumerate() {
            if i == 0 {
                let desc = if input.fine > 0 { "Late payment fine" } else { "Late payment fine (waived)" };
                add_item(inv, desc, input.fine, "fine")?;
            } else {
                add_item(inv, "Late payment fine (included in earlier voucher)", 0, "fine")?;
            }
        }
    }
    if input.discount > 0 {
        let Some(inv) = target.as_deref() else { bail!("There is no voucher to apply the discount to.") };
        let desc = if input.discount_reason.trim().is_empty() { "Discount".to_string() } else { format!("Discount: {}", input.discount_reason.trim()) };
        add_item(inv, &desc, -input.discount, "discount")?;
    }
    if input.amount == 0 {
        return Ok(None);
    }

    let code = device_code(conn)?;
    let seq: i64 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM payments WHERE device_code = ?1 AND campus_id = ?2",
        params![code, student.campus_id],
        |r| r.get(0),
    )?;
    let campus_code: String = conn
        .query_row("SELECT code FROM campuses WHERE id = ?1", [&student.campus_id], |r| r.get(0))
        .unwrap_or_else(|_| "R".into());
    let receipt_no = format!("{campus_code}-{code}-{seq:05}");
    let id = new_id();
    let method = if input.method.trim().is_empty() { "cash" } else { input.method.trim() };
    conn.execute(
        "INSERT INTO payments (id, receipt_no, device_code, seq, student_id, date, amount, method, reference, note, received_by, created_at, updated_at, campus_id, bank_account_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, ?14)",
        params![id, receipt_no, code, seq, student.id, input.date, input.amount, method, input.reference.trim(), input.note.trim(), user_id, now, student.campus_id, input.bank_account_id],
    )?;
    Ok(Some(id))
}

#[tauri::command]
pub async fn collect_payment(state: State<'_, AppState>, input: CollectInput) -> AppResult<Option<String>> {
    let me = state.require(ACCOUNTANT)?;
    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let id = collect_inner(&tx, &input, &me.id)?;
    if let (Some(pid), Some(proof)) = (&id, &input.proof) {
        crate::attachments::save_proof(&tx, &state.data_dir, pid, proof, &me.id)?;
    }
    let s = load_student(&tx, &input.student_id)?;
    let cur = settings::get(&tx, "currency")?;
    let mut details = format!("{} ({}), {} {}", s.name, s.admission_no, cur, input.amount as f64 / 100.0);
    if input.discount > 0 {
        details.push_str(&format!(", discount {}", input.discount as f64 / 100.0));
    }
    if input.fine > 0 {
        details.push_str(&format!(", fine {}", input.fine as f64 / 100.0));
    }
    log(&tx, &me, "Collected fee", &details)?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(id)
}

#[tauri::command]
pub async fn void_payment(state: State<'_, AppState>, id: String, reason: String) -> AppResult<()> {
    let me = state.require(ADMIN)?;
    if reason.trim().is_empty() {
        bail!("Please give a reason for cancelling this receipt.");
    }
    let conn = state.conn();
    let (receipt, amount, voided): (String, i64, i64) =
        conn.query_row("SELECT receipt_no, amount, voided FROM payments WHERE id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    if voided == 1 {
        bail!("This receipt is already cancelled.");
    }
    let now = now_ms();
    conn.execute(
        "UPDATE payments SET voided = 1, void_reason = ?1, voided_by = ?2, voided_at = ?3, updated_at = MAX(?3, updated_at + 1) WHERE id = ?4",
        params![reason.trim(), me.id, now, id],
    )?;
    log(&conn, &me, "Cancelled receipt", &format!("{receipt}, amount {}, reason: {}", amount as f64 / 100.0, reason.trim()))?;
    drop(conn);
    state.sync.notify_change();
    Ok(())
}

// ---------------- receipt ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptLine {
    pub label: String,
    pub amount: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptDoc {
    pub payment: PaymentRow,
    pub student: Student,
    pub class_name: String,
    pub lines: Vec<ReceiptLine>,
    pub balance_after: i64,
}

#[tauri::command]
pub async fn receipt_doc(state: State<'_, AppState>, payment_id: String) -> AppResult<ReceiptDoc> {
    state.require(VIEWER)?;
    let conn = state.conn();
    let payment = query_payments(&conn, &PaymentFilter { include_voided: true, id: payment_id.clone(), ..Default::default() })?
        .into_iter()
        .next();
    let Some(payment) = payment else { bail!("Receipt not found.") };
    let student = load_student(&conn, &payment.student_id)?;
    let allocations: Vec<Allocation> = ledger::payment_allocations(&conn, &payment.student_id)?.remove(&payment.id).unwrap_or_default();
    let lines = allocations
        .into_iter()
        .map(|a| ReceiptLine {
            label: if a.invoice_id.is_empty() { "Paid in advance".into() } else { format!("Fee for {} (voucher {})", period_label(&a.period), a.number) },
            amount: a.amount,
        })
        .collect();
    // Balance as it stood right after this payment.
    let billed: i64 = conn.query_row(
        "SELECT COALESCE(SUM(ii.amount), 0) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         WHERE i.student_id = ?1 AND i.deleted = 0 AND ii.deleted = 0 AND ii.created_at <= ?2",
        params![payment.student_id, payment.created_at],
        |r| r.get(0),
    )?;
    let paid: i64 = conn.query_row(
        "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE student_id = ?1 AND deleted = 0 AND voided = 0 AND created_at <= ?2",
        params![payment.student_id, payment.created_at],
        |r| r.get(0),
    )?;
    Ok(ReceiptDoc { class_name: class_name(&conn, &student.class_id)?, student, lines, balance_after: billed - paid, payment })
}
