//! Setting up a school from one Excel file, `SmartSchoolFees-Setup.xlsx`.
//!
//! The file can be on this computer or anywhere in the school's GitHub repository (the app looks
//! for it by name). Sheets, each with a header row:
//!
//! * School: two columns, Setting and Value (School name, Currency, Session starts in,
//!   Academic session, Fee due day, Late fine type, Late fine amount, Highest late fine,
//!   WhatsApp country code).
//! * Campuses: Campus, Code, Address, Phone, Email.
//! * Bank accounts: Campus, Bank name, Account title, Account number, IBAN, Branch.
//! * Fee types: Campus (empty = every campus), Fee type, Charged (Monthly / One time), Months.
//! * Classes: Campus, Class, Sections, Order.
//! * Class fees: Campus, Class, then one column per fee type (amount for new admissions).
//! * Students: Campus, Admission No, Student Name, Father/Guardian Name, Mother Name, Gender,
//!   Date of Birth, Class, Section, Roll No, Phone, Phone 2, Email, Address, Admission Date,
//!   Fees Start Month, Family Code, Status, Previous Dues, Concession %, Concession Reason, Notes,
//!   then optional columns named after fee types: the student's own monthly fee.
//! * Staff (optional): Full name, Username, Role, Campus, Temporary password.
//! * Payments (optional, history from the old system): Campus, Admission No, Date, Amount, Paid by,
//!   Bank account number, Reference, Received by, Late fine, Discount, Discount reason, Note,
//!   Cancelled, Cancel reason. Monthly vouchers are made first (School sheet: "Make fee vouchers
//!   from" and "Make fee vouchers up to"), then payments are applied oldest fee first.
//! * Expenses (optional): Campus, Date, Category, Details, Amount, Paid by, Paid to, Reference.

use crate::db::{log_activity, meta_set, new_id, now_ms};
use crate::error::{bail, AppError, AppResult};
use crate::excel::{cell_text, norm, normalize_date};
use crate::state::{AppState, SessionUser, ADMIN};
use calamine::{open_workbook_auto, Reader};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

pub const SETUP_FILE_NAME: &str = "SmartSchoolFees-Setup.xlsx";

/// One sheet as rows of text keyed by normalised header.
struct Sheet {
    headers: Vec<String>,
    raw_headers: Vec<String>,
    rows: Vec<Vec<String>>,
}

impl Sheet {
    fn col(&self, names: &[&str]) -> Option<usize> {
        names.iter().find_map(|n| self.headers.iter().position(|h| h == &norm(n)))
    }
    fn get<'a>(&self, row: &'a [String], names: &[&str]) -> &'a str {
        self.col(names).and_then(|i| row.get(i)).map(|s| s.trim()).unwrap_or("")
    }
}

fn read_workbook(path: &str) -> AppResult<HashMap<String, Sheet>> {
    let mut wb = open_workbook_auto(path).map_err(|e| AppError::msg(format!("Could not open the setup file: {e}")))?;
    let mut out = HashMap::new();
    for name in wb.sheet_names().to_vec() {
        let range = wb.worksheet_range(&name).map_err(|e| AppError::msg(format!("Could not read the sheet {name}: {e}")))?;
        let mut rows = range.rows().map(|r| r.iter().map(cell_text).collect::<Vec<String>>());
        let Some(raw_headers) = rows.next() else { continue };
        let headers = raw_headers.iter().map(|h| norm(h)).collect();
        let rows: Vec<Vec<String>> = rows.filter(|r| r.iter().any(|c| !c.trim().is_empty())).collect();
        out.insert(norm(&name), Sheet { headers, raw_headers, rows });
    }
    Ok(out)
}

/// "4,500", "Rs. 4500", 4500.5 -> minor units. Empty -> None.
fn money(s: &str) -> Result<Option<i64>, String> {
    let clean: String = s.chars().filter(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();
    if clean.is_empty() {
        return Ok(None);
    }
    clean.parse::<f64>().map(|v| Some((v * 100.0).round() as i64)).map_err(|_| format!("'{s}' is not an amount"))
}

const MONTHS: [&str; 12] = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

fn month_number(s: &str) -> Option<u32> {
    let t = s.trim().to_lowercase();
    if let Ok(n) = t.parse::<u32>() {
        return (1..=12).contains(&n).then_some(n);
    }
    if t.len() < 3 {
        return None;
    }
    MONTHS.iter().position(|m| m.starts_with(&t[..3])).map(|i| i as u32 + 1)
}

/// "2026-02", "Feb 2026", "February 2026", "2026-02-15", an Excel date -> "2026-02".
fn year_month(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if t.len() == 7 && t.as_bytes()[4] == b'-' && t[..4].parse::<u32>().is_ok() && month_number(&t[5..]).is_some() {
        return Some(t.to_string());
    }
    let d = normalize_date(t);
    if d.len() == 10 {
        return Some(d[..7].to_string());
    }
    let parts: Vec<&str> = t.split(|c: char| c == ' ' || c == '-' || c == '/' || c == ',').filter(|p| !p.is_empty()).collect();
    if parts.len() == 2 {
        let (a, b) = (parts[0], parts[1]);
        if let (Some(m), Ok(y)) = (month_number(a), b.parse::<u32>()) {
            return Some(format!("{y:04}-{m:02}"));
        }
        if let (Ok(y), Some(m)) = (a.parse::<u32>(), month_number(b)) {
            return Some(format!("{y:04}-{m:02}"));
        }
    }
    None
}

// ---------------- parsed content ----------------

#[derive(Default)]
struct CampusIn {
    name: String,
    code: String,
    address: String,
    phone: String,
    email: String,
}

struct HeadIn {
    campus: String,
    name: String,
    once: bool,
    months: String,
}

#[derive(Serialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CampusSummary {
    pub name: String,
    pub classes: i64,
    pub students: i64,
    pub bank_accounts: i64,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SetupSummary {
    pub school_name: String,
    pub campuses: Vec<CampusSummary>,
    pub fee_types: i64,
    pub students: i64,
    pub staff: i64,
    pub payments: i64,
    pub expenses: i64,
    /// e.g. "Aug 2026 to Nov 2026" when the file asks for vouchers to be made.
    pub voucher_months: String,
    /// Problems that stop the file from being loaded.
    pub errors: Vec<String>,
    /// Rows that will be skipped or adjusted.
    pub warnings: Vec<String>,
}

struct Parsed {
    settings: Vec<(&'static str, String)>,
    campuses: Vec<CampusIn>,
    banks: Vec<(String, crate::bank::BankAccount)>,
    heads: Vec<HeadIn>,
    classes: Vec<(String, String, String, i64)>, // campus, class, sections, order
    class_fees: Vec<(String, String, String, i64)>, // campus, class, head, amount
    students: Vec<StudentIn>,
    vouchers_from: Option<String>,
    vouchers_to: Option<String>,
    staff: Vec<StaffIn>,
    payments: Vec<PaymentIn>,
    expenses: Vec<ExpenseIn>,
    summary: SetupSummary,
}

struct StaffIn {
    full_name: String,
    username: String,
    role: &'static str,
    campus: String,
    password: String,
}

struct PaymentIn {
    line: usize,
    campus: String,
    adm: String,
    date: String,
    amount: i64,
    method: &'static str,
    bank_number: String,
    reference: String,
    received_by: String,
    fine: i64,
    discount: i64,
    discount_reason: String,
    note: String,
    cancelled: bool,
    cancel_reason: String,
}

struct ExpenseIn {
    campus: String,
    date: String,
    category: String,
    details: String,
    amount: i64,
    method: &'static str,
    paid_to: String,
    reference: String,
}

fn method_of(s: &str) -> &'static str {
    let t = norm(s);
    if t.is_empty() || t.contains("cash") {
        "cash"
    } else if t.contains("bank") || t.contains("deposit") {
        "bank"
    } else if t.contains("online") || t.contains("transfer") || t.contains("easypaisa") || t.contains("jazzcash") || t.contains("raast") {
        "online"
    } else if t.contains("cheque") || t.contains("check") {
        "cheque"
    } else if t.contains("card") {
        "card"
    } else {
        "other"
    }
}

fn digits(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase()
}

fn yes(s: &str) -> bool {
    matches!(norm(s).as_str(), "yes" | "y" | "true" | "1" | "cancelled" | "canceled")
}

struct StudentIn {
    campus: String,
    s: crate::students::Student,
    class_name: String,
    own_fees: Vec<(String, i64)>,
    previous_dues: i64,
    concession: i64,
    concession_reason: String,
}

fn key(s: &str) -> String {
    s.trim().to_lowercase()
}

fn parse(path: &str) -> AppResult<Parsed> {
    let book = read_workbook(path)?;
    let mut sum = SetupSummary::default();
    let empty = Sheet { headers: vec![], raw_headers: vec![], rows: vec![] };
    let sheet = |name: &str| book.get(&norm(name)).unwrap_or(&empty);

    // School settings
    let mut settings: Vec<(&'static str, String)> = Vec::new();
    let mut vouchers_from: Option<String> = None;
    let mut vouchers_to: Option<String> = None;
    let school = sheet("School");
    for row in &school.rows {
        let k = norm(row.first().map(|s| s.as_str()).unwrap_or(""));
        let v = row.get(1).map(|s| s.trim().to_string()).unwrap_or_default();
        if v.is_empty() {
            continue;
        }
        match k.as_str() {
            "schoolname" => settings.push(("school_name", v)),
            "currency" => settings.push(("currency", v)),
            "academicsession" | "session" => settings.push(("academic_year", v)),
            "sessionstartsin" | "sessionstartmonth" => match month_number(&v) {
                Some(m) => settings.push(("session_start_month", m.to_string())),
                None => sum.warnings.push(format!("School sheet: '{v}' is not a month name.")),
            },
            "feedueday" | "dueday" => settings.push(("voucher_due_day", v.parse::<u32>().unwrap_or(10).clamp(1, 28).to_string())),
            "latefinetype" => {
                let t = norm(&v);
                let mode = if t.contains("day") { "per_day" } else if t.contains("fix") { "fixed" } else { "none" };
                settings.push(("late_fee_mode", mode.into()));
            }
            "latefineamount" => match money(&v) {
                Ok(Some(a)) => settings.push(("late_fee_amount", a.to_string())),
                _ => sum.warnings.push(format!("School sheet: late fine '{v}' is not an amount.")),
            },
            "highestlatefine" => {
                if let Ok(Some(a)) = money(&v) {
                    settings.push(("late_fee_max", a.to_string()));
                }
            }
            "whatsappcountrycode" | "countrycode" => settings.push(("phone_country_code", v.chars().filter(|c| c.is_ascii_digit()).collect())),
            "makefeevouchersfrom" | "vouchersfrom" => match year_month(&v) {
                Some(m) => vouchers_from = Some(m),
                None => sum.warnings.push(format!("School sheet: '{v}' is not a month, so no fee vouchers will be made.")),
            },
            "makefeevouchersupto" | "vouchersupto" | "makefeevouchersto" => match year_month(&v) {
                Some(m) => vouchers_to = Some(m),
                None => sum.warnings.push(format!("School sheet: '{v}' is not a month.")),
            },
            _ => {}
        }
    }
    sum.school_name = settings.iter().find(|(k, _)| *k == "school_name").map(|(_, v)| v.clone()).unwrap_or_else(|| "The Smart School".into());

    // Campuses
    let cs = sheet("Campuses");
    let mut campuses: Vec<CampusIn> = Vec::new();
    for row in &cs.rows {
        let name = cs.get(row, &["Campus", "Campus name", "Name"]).to_string();
        if name.is_empty() {
            continue;
        }
        if campuses.iter().any(|c| key(&c.name) == key(&name)) {
            sum.warnings.push(format!("Campuses sheet: {name} appears twice; the second row is skipped."));
            continue;
        }
        campuses.push(CampusIn {
            name,
            code: cs.get(row, &["Code", "Short code"]).to_uppercase(),
            address: cs.get(row, &["Address"]).into(),
            phone: cs.get(row, &["Phone", "Phone numbers"]).into(),
            email: cs.get(row, &["Email"]).into(),
        });
    }
    if campuses.is_empty() {
        sum.errors.push("The Campuses sheet is missing or empty. Add at least one campus.".into());
    }
    let campus_known = |c: &str| campuses.iter().any(|x| key(&x.name) == key(c));
    let single_campus = if campuses.len() == 1 { campuses[0].name.clone() } else { String::new() };
    let campus_of = |c: &str| if c.trim().is_empty() { single_campus.clone() } else { c.trim().to_string() };

    // Bank accounts
    let bs = sheet("Bank accounts");
    let mut banks = Vec::new();
    for (i, row) in bs.rows.iter().enumerate() {
        let campus = campus_of(bs.get(row, &["Campus"]));
        let bank = bs.get(row, &["Bank name", "Bank"]);
        let number = bs.get(row, &["Account number", "Account no", "Account"]);
        if bank.is_empty() && number.is_empty() {
            continue;
        }
        if !campus_known(&campus) || bank.is_empty() || number.is_empty() {
            sum.warnings.push(format!("Bank accounts row {}: needs a known campus, bank name and account number; skipped.", i + 2));
            continue;
        }
        banks.push((
            campus,
            crate::bank::BankAccount {
                bank_name: bank.into(),
                account_title: bs.get(row, &["Account title", "Title"]).into(),
                account_number: number.into(),
                iban: bs.get(row, &["IBAN"]).into(),
                branch: bs.get(row, &["Branch"]).into(),
                sort_order: i as i64,
                active: true,
                ..Default::default()
            },
        ));
    }

    // Fee types (empty campus = all campuses)
    let fs = sheet("Fee types");
    let mut heads: Vec<HeadIn> = Vec::new();
    for (i, row) in fs.rows.iter().enumerate() {
        let name = fs.get(row, &["Fee type", "Fee", "Name"]).to_string();
        if name.is_empty() {
            continue;
        }
        let charged = norm(fs.get(row, &["Charged", "Frequency", "How often"]));
        let once = charged.contains("one") || charged.contains("once");
        let months_text = fs.get(row, &["Months", "Charged in"]);
        let mut months = Vec::new();
        for part in months_text.split(|c: char| c == ',' || c == ';' || c == '/' || c == '&') {
            if part.trim().is_empty() || norm(part).contains("every") || norm(part).contains("all") {
                continue;
            }
            match month_number(part) {
                Some(m) => months.push(m.to_string()),
                None => sum.warnings.push(format!("Fee types row {}: '{}' is not a month name.", i + 2, part.trim())),
            }
        }
        let campus_cell = fs.get(row, &["Campus"]);
        let targets: Vec<String> = if campus_cell.is_empty() {
            campuses.iter().map(|c| c.name.clone()).collect()
        } else if campus_known(campus_cell) {
            vec![campus_cell.to_string()]
        } else {
            sum.warnings.push(format!("Fee types row {}: unknown campus '{campus_cell}'; skipped.", i + 2));
            continue;
        };
        for campus in targets {
            if heads.iter().any(|h| key(&h.campus) == key(&campus) && key(&h.name) == key(&name)) {
                continue;
            }
            heads.push(HeadIn { campus, name: name.clone(), once, months: months.join(",") });
        }
    }
    if heads.is_empty() {
        sum.errors.push("The Fee types sheet is missing or empty. Add fee types such as Tuition Fee.".into());
    }
    sum.fee_types = heads.iter().map(|h| key(&h.name)).collect::<std::collections::HashSet<_>>().len() as i64;
    let head_named = |campus: &str, header: &str| -> Option<String> {
        heads.iter().find(|h| key(&h.campus) == key(campus) && norm(&h.name) == norm(header)).map(|h| h.name.clone())
    };

    // Classes
    let cl = sheet("Classes");
    let mut classes: Vec<(String, String, String, i64)> = Vec::new();
    for (i, row) in cl.rows.iter().enumerate() {
        let campus = campus_of(cl.get(row, &["Campus"]));
        let name = cl.get(row, &["Class", "Class name"]).to_string();
        if name.is_empty() {
            continue;
        }
        if !campus_known(&campus) {
            sum.warnings.push(format!("Classes row {}: unknown campus '{campus}'; skipped.", i + 2));
            continue;
        }
        if classes.iter().any(|c| key(&c.0) == key(&campus) && key(&c.1) == key(&name)) {
            continue;
        }
        let order = cl.get(row, &["Order"]).parse::<i64>().unwrap_or(i as i64 + 1);
        classes.push((campus, name, cl.get(row, &["Sections", "Section"]).replace(' ', ""), order));
    }

    // Class fees (wide: one column per fee type)
    let cf = sheet("Class fees");
    let mut class_fees = Vec::new();
    for (i, row) in cf.rows.iter().enumerate() {
        let campus = campus_of(cf.get(row, &["Campus"]));
        let class = cf.get(row, &["Class"]).to_string();
        if class.is_empty() {
            continue;
        }
        if !classes.iter().any(|c| key(&c.0) == key(&campus) && key(&c.1) == key(&class)) {
            sum.warnings.push(format!("Class fees row {}: {class} is not in the Classes sheet for {campus}; skipped.", i + 2));
            continue;
        }
        for (ci, header) in cf.raw_headers.iter().enumerate() {
            let Some(head) = head_named(&campus, header) else { continue };
            match money(row.get(ci).map(|s| s.as_str()).unwrap_or("")) {
                Ok(Some(a)) if a > 0 => class_fees.push((campus.clone(), class.clone(), head, a)),
                Ok(_) => {}
                Err(e) => sum.warnings.push(format!("Class fees row {}: {e}.", i + 2)),
            }
        }
    }

    // Students
    let st = sheet("Students");
    let mut students: Vec<StudentIn> = Vec::new();
    let mut seen_adm: std::collections::HashSet<(String, String)> = Default::default();
    let mut counts: HashMap<String, (i64, i64)> = HashMap::new();
    for (i, row) in st.rows.iter().enumerate() {
        let line = i + 2;
        let campus = campus_of(st.get(row, &["Campus"]));
        let name = st.get(row, &["Student Name", "Name", "Student"]);
        if name.is_empty() {
            sum.warnings.push(format!("Students row {line}: no student name; skipped."));
            continue;
        }
        if !campus_known(&campus) {
            sum.warnings.push(format!("Students row {line} ({name}): unknown campus '{campus}'; skipped."));
            continue;
        }
        let class_name = st.get(row, &["Class"]).to_string();
        if class_name.is_empty() {
            sum.warnings.push(format!("Students row {line} ({name}): no class; skipped."));
            continue;
        }
        if !classes.iter().any(|c| key(&c.0) == key(&campus) && key(&c.1) == key(&class_name)) {
            classes.push((campus.clone(), class_name.clone(), String::new(), 1000 + classes.len() as i64));
            sum.warnings.push(format!("Students row {line}: class {class_name} was not in the Classes sheet, so it will be added."));
        }
        let adm = st.get(row, &["Admission No", "Admission Number", "Adm No", "GR No"]).to_string();
        if !adm.is_empty() && !seen_adm.insert((key(&campus), key(&adm))) {
            sum.warnings.push(format!("Students row {line} ({name}): admission no. {adm} is used twice at {campus}; skipped."));
            continue;
        }
        let status = match norm(st.get(row, &["Status"])).as_str() {
            "" | "studying" | "active" => "active",
            "left" | "leftschool" => "left",
            "passedout" | "graduated" => "graduated",
            other => {
                sum.warnings.push(format!("Students row {line} ({name}): status '{other}' not understood, using Studying."));
                "active"
            }
        };
        let admission_date = normalize_date(st.get(row, &["Admission Date", "Date of Admission"]));
        let fee_start_text = st.get(row, &["Fees Start Month", "Fee Start Month", "Fees Start"]);
        let fee_start = match year_month(fee_start_text) {
            Some(m) => m,
            None => {
                if !fee_start_text.is_empty() {
                    sum.warnings.push(format!("Students row {line} ({name}): fees start month '{fee_start_text}' not understood; using the admission month."));
                }
                if admission_date.len() >= 7 { admission_date[..7].to_string() } else { String::new() }
            }
        };
        let gender = match norm(st.get(row, &["Gender"])).as_str() {
            "m" | "male" | "boy" => "Male",
            "f" | "female" | "girl" => "Female",
            _ => "",
        };
        let mut own_fees = Vec::new();
        for (ci, header) in st.raw_headers.iter().enumerate() {
            let Some(head) = head_named(&campus, header) else { continue };
            match money(row.get(ci).map(|s| s.as_str()).unwrap_or("")) {
                Ok(Some(a)) if a >= 0 => own_fees.push((head, a)),
                Ok(_) => {}
                Err(e) => sum.warnings.push(format!("Students row {line} ({name}): {e}.")),
            }
        }
        let previous_dues = match money(st.get(row, &["Previous Dues", "Arrears", "Opening Balance"])) {
            Ok(v) => v.unwrap_or(0),
            Err(e) => {
                sum.warnings.push(format!("Students row {line} ({name}): {e}."));
                0
            }
        };
        let concession = st.get(row, &["Concession %", "Concession"]).trim_end_matches('%').trim().parse::<f64>().unwrap_or(0.0).round() as i64;
        let e = counts.entry(key(&campus)).or_default();
        e.1 += 1;
        students.push(StudentIn {
            campus: campus.clone(),
            class_name,
            s: crate::students::Student {
                admission_no: adm,
                roll_no: st.get(row, &["Roll No", "Roll Number"]).into(),
                name: name.into(),
                father_name: st.get(row, &["Father/Guardian Name", "Father Name", "Guardian Name", "Father"]).into(),
                mother_name: st.get(row, &["Mother Name", "Mother"]).into(),
                gender: gender.into(),
                dob: normalize_date(st.get(row, &["Date of Birth", "DOB"])),
                phone: st.get(row, &["Phone", "Mobile"]).into(),
                phone2: st.get(row, &["Phone 2", "Second Phone"]).into(),
                email: st.get(row, &["Email"]).into(),
                address: st.get(row, &["Address"]).into(),
                section: st.get(row, &["Section"]).into(),
                admission_date,
                status: status.into(),
                family_code: st.get(row, &["Family Code"]).into(),
                notes: st.get(row, &["Notes", "Remarks"]).into(),
                fee_start,
                ..Default::default()
            },
            own_fees,
            previous_dues,
            concession: concession.clamp(0, 100),
            concession_reason: st.get(row, &["Concession Reason"]).into(),
        });
    }
    if students.is_empty() {
        sum.warnings.push("The Students sheet is missing or empty. You can add students later.".into());
    }

    // Staff accounts
    let sf = sheet("Staff");
    let mut staff: Vec<StaffIn> = Vec::new();
    for (i, row) in sf.rows.iter().enumerate() {
        let username = sf.get(row, &["Username", "User name"]).to_string();
        let full_name = sf.get(row, &["Full name", "Name"]).to_string();
        if username.is_empty() {
            continue;
        }
        if staff.iter().any(|x| key(&x.username) == key(&username)) {
            sum.warnings.push(format!("Staff row {}: username {username} is used twice; skipped.", i + 2));
            continue;
        }
        let role = match norm(sf.get(row, &["Role"])).as_str() {
            "administrator" | "admin" => "admin",
            "accountant" => "accountant",
            _ => "viewer",
        };
        let campus = sf.get(row, &["Campus"]).to_string();
        if !campus.is_empty() && !campus_known(&campus) {
            sum.warnings.push(format!("Staff row {}: unknown campus '{campus}'; {username} will see all campuses.", i + 2));
        }
        let password = sf.get(row, &["Temporary password", "Password"]).to_string();
        if !password.is_empty() && password.chars().count() < 6 {
            sum.warnings.push(format!("Staff row {}: the password for {username} is shorter than 6 characters, so the account is switched off until an administrator sets one.", i + 2));
        }
        staff.push(StaffIn { full_name: if full_name.is_empty() { username.clone() } else { full_name }, username, role, campus, password });
    }

    // Payments (history)
    let known_adm: std::collections::HashSet<(String, String)> =
        students.iter().filter(|s| !s.s.admission_no.is_empty()).map(|s| (key(&s.campus), key(&s.s.admission_no))).collect();
    let today = crate::db::today();
    let ps = sheet("Payments");
    let mut payments: Vec<PaymentIn> = Vec::new();
    for (i, row) in ps.rows.iter().enumerate() {
        let line = i + 2;
        let campus = campus_of(ps.get(row, &["Campus"]));
        let adm = ps.get(row, &["Admission No", "Admission Number", "Adm No"]).to_string();
        if adm.is_empty() {
            continue;
        }
        if !known_adm.contains(&(key(&campus), key(&adm))) {
            sum.warnings.push(format!("Payments row {line}: no student with admission no. {adm} at {campus}; skipped."));
            continue;
        }
        let date = normalize_date(ps.get(row, &["Date", "Payment date"]));
        if date.is_empty() || date > today {
            sum.warnings.push(format!("Payments row {line}: the date is missing, not a date, or in the future; skipped."));
            continue;
        }
        let amount_of = |names: &[&str], what: &str, sum: &mut SetupSummary| match money(ps.get(row, names)) {
            Ok(v) => v.unwrap_or(0).max(0),
            Err(e) => {
                sum.warnings.push(format!("Payments row {line}: {what} {e}."));
                0
            }
        };
        let amount = amount_of(&["Amount", "Amount received"], "amount", &mut sum);
        let fine = amount_of(&["Late fine", "Fine"], "late fine", &mut sum);
        let discount = amount_of(&["Discount"], "discount", &mut sum);
        if amount == 0 && discount == 0 && fine == 0 {
            sum.warnings.push(format!("Payments row {line}: no amount; skipped."));
            continue;
        }
        payments.push(PaymentIn {
            line,
            campus,
            adm,
            date,
            amount,
            method: method_of(ps.get(row, &["Paid by", "Method"])),
            bank_number: ps.get(row, &["Bank account number", "Bank account", "Paid into"]).into(),
            reference: ps.get(row, &["Reference", "Transaction no", "Cheque no"]).into(),
            received_by: ps.get(row, &["Received by"]).into(),
            fine,
            discount,
            discount_reason: ps.get(row, &["Discount reason"]).into(),
            note: ps.get(row, &["Note", "Notes"]).into(),
            cancelled: yes(ps.get(row, &["Cancelled", "Canceled"])),
            cancel_reason: ps.get(row, &["Cancel reason", "Reason cancelled"]).into(),
        });
    }

    // Expenses (history)
    let es = sheet("Expenses");
    let mut expenses: Vec<ExpenseIn> = Vec::new();
    for (i, row) in es.rows.iter().enumerate() {
        let campus = campus_of(es.get(row, &["Campus"]));
        let amount = money(es.get(row, &["Amount"])).ok().flatten().unwrap_or(0);
        if amount <= 0 {
            continue;
        }
        let date = normalize_date(es.get(row, &["Date"]));
        if !campus_known(&campus) || date.is_empty() {
            sum.warnings.push(format!("Expenses row {}: needs a known campus and a date; skipped.", i + 2));
            continue;
        }
        let category = es.get(row, &["Category"]);
        expenses.push(ExpenseIn {
            campus,
            date,
            category: if category.is_empty() { "Miscellaneous".into() } else { category.into() },
            details: es.get(row, &["Details", "Description"]).into(),
            amount,
            method: method_of(es.get(row, &["Paid by", "Method"])),
            paid_to: es.get(row, &["Paid to"]).into(),
            reference: es.get(row, &["Reference", "Bill no"]).into(),
        });
    }
    sum.staff = staff.len() as i64;
    sum.payments = payments.len() as i64;
    sum.expenses = expenses.len() as i64;
    if let Some(from) = &vouchers_from {
        let to = vouchers_to.clone().unwrap_or_else(|| today[..7].to_string());
        if to < *from {
            sum.warnings.push("School sheet: the last voucher month is before the first; no fee vouchers will be made.".into());
        } else {
            sum.voucher_months = if &to == from {
                crate::ledger::period_label(from)
            } else {
                format!("{} to {}", crate::ledger::period_label(from), crate::ledger::period_label(&to))
            };
        }
    }
    for c in &classes {
        counts.entry(key(&c.0)).or_default().0 += 1;
    }
    sum.students = students.len() as i64;
    sum.campuses = campuses
        .iter()
        .map(|c| {
            let (classes, students) = counts.get(&key(&c.name)).copied().unwrap_or((0, 0));
            CampusSummary { name: c.name.clone(), classes, students, bank_accounts: banks.iter().filter(|b| key(&b.0) == key(&c.name)).count() as i64 }
        })
        .collect();
    if sum.warnings.len() > 200 {
        let more = sum.warnings.len() - 200;
        sum.warnings.truncate(200);
        sum.warnings.push(format!("And {more} more."));
    }
    Ok(Parsed { settings, campuses, banks, heads, classes, class_fees, students, vouchers_from, vouchers_to, staff, payments, expenses, summary: sum })
}

pub fn inspect_setup_file_sync(path: &str) -> AppResult<SetupSummary> {
    Ok(parse(path)?.summary)
}

/// Check a setup file without changing anything.
#[tauri::command]
pub async fn inspect_setup_file(path: String) -> AppResult<SetupSummary> {
    inspect_setup_file_sync(&path)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminInput {
    pub full_name: String,
    pub username: String,
    pub password: String,
}

/// Write everything from the file into a fresh database. Returns the id of the first campus.
pub fn import_into(conn: &Connection, path: &str, admin_id: &str, admin_name: &str) -> AppResult<(String, SetupSummary)> {
    let p = parse(path)?;
    if !p.summary.errors.is_empty() {
        bail!("{}", p.summary.errors.join(" "));
    }
    let now = now_ms();
    for (k, v) in &p.settings {
        crate::settings::put(conn, k, v)?;
    }
    let mut campus_ids: HashMap<String, String> = HashMap::new();
    for (i, c) in p.campuses.iter().enumerate() {
        let id = new_id();
        let code = if c.code.is_empty() { c.name.chars().filter(|ch| ch.is_alphabetic()).take(3).collect::<String>().to_uppercase() } else { c.code.clone() };
        conn.execute(
            "INSERT INTO campuses (id, name, code, address, phone, email, bank_details, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, ?8, ?8)",
            params![id, c.name, code, c.address, c.phone, c.email, i as i64 + 1, now],
        )?;
        campus_ids.insert(key(&c.name), id);
    }
    let mut bank_ids: HashMap<String, Vec<(String, String)>> = HashMap::new(); // campus key -> (account digits, id)
    for (campus, b) in &p.banks {
        let account = crate::bank::BankAccount { campus_id: campus_ids[&key(campus)].clone(), ..b.clone() };
        let id = crate::bank::insert_account(conn, &account, now)?;
        bank_ids.entry(key(campus)).or_default().push((digits(&b.account_number), id.clone()));
        if !b.iban.is_empty() {
            bank_ids.entry(key(campus)).or_default().push((digits(&b.iban), id));
        }
    }
    let mut head_ids: HashMap<(String, String), String> = HashMap::new();
    for (i, h) in p.heads.iter().enumerate() {
        let id = new_id();
        conn.execute(
            "INSERT INTO fee_heads (id, campus_id, name, frequency, months, sort_order, active, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)",
            params![id, campus_ids[&key(&h.campus)], h.name, if h.once { "once" } else { "monthly" }, h.months, i as i64 + 1, now],
        )?;
        head_ids.insert((key(&h.campus), key(&h.name)), id);
    }
    let mut class_ids: HashMap<(String, String), String> = HashMap::new();
    for (campus, name, sections, order) in &p.classes {
        let id = new_id();
        conn.execute(
            "INSERT INTO classes (id, campus_id, name, sections, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, campus_ids[&key(campus)], name, sections, order, now],
        )?;
        class_ids.insert((key(campus), key(name)), id);
    }
    for (campus, class, head, amount) in &p.class_fees {
        let cid = &class_ids[&(key(campus), key(class))];
        let hid = &head_ids[&(key(campus), key(head))];
        conn.execute(
            "INSERT INTO class_fees (id, class_id, fee_head_id, amount, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![crate::academics::class_fee_id(cid, hid), cid, hid, amount, now],
        )?;
    }
    // Class fees for monthly fee types, to fill in students without their own amount.
    let mut class_monthly: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    for (campus, class, head, amount) in &p.class_fees {
        let h = p.heads.iter().find(|h| key(&h.campus) == key(campus) && key(&h.name) == key(head));
        if h.map(|h| !h.once).unwrap_or(false) {
            class_monthly.entry(class_ids[&(key(campus), key(class))].clone()).or_default().push((head_ids[&(key(campus), key(head))].clone(), *amount));
        }
    }
    let mut next_adm: HashMap<String, i64> = HashMap::new();
    let mut student_ids: HashMap<(String, String), String> = HashMap::new();
    let mut ins_conc = conn.prepare_cached(
        "INSERT INTO concessions (id, student_id, fee_head_id, kind, value, reason, created_at, updated_at) VALUES (?1, ?2, ?3, 'percent', ?4, ?5, ?6, ?6)",
    )?;
    let mut ins_charge = conn.prepare_cached(
        "INSERT INTO charges (id, student_id, fee_head_id, description, amount, created_by, created_at, updated_at) VALUES (?1, ?2, '', 'Previous dues brought forward', ?3, ?4, ?5, ?5)",
    )?;
    for st in &p.students {
        let campus_id = campus_ids[&key(&st.campus)].clone();
        let class_id = class_ids[&(key(&st.campus), key(&st.class_name))].clone();
        let mut s = st.s.clone();
        s.campus_id = campus_id.clone();
        s.class_id = class_id.clone();
        if s.admission_no.is_empty() {
            let n = next_adm.entry(campus_id.clone()).or_insert(100000);
            *n += 1;
            s.admission_no = n.to_string();
        }
        let sid = crate::students::upsert_student(conn, &s)?;
        student_ids.insert((key(&st.campus), key(&s.admission_no)), sid.clone());
        // Own fees: given amounts first, then the class amount for the rest.
        let mut given: HashMap<String, i64> = HashMap::new();
        for (head, amount) in &st.own_fees {
            given.insert(head_ids[&(key(&st.campus), key(head))].clone(), *amount);
        }
        for (hid, amount) in class_monthly.get(&class_id).cloned().unwrap_or_default() {
            given.entry(hid).or_insert(amount);
        }
        for (hid, amount) in &given {
            crate::fees::set_student_fee(conn, &sid, hid, *amount, now)?;
        }
        if st.concession > 0 {
            let tuition = p
                .heads
                .iter()
                .filter(|h| key(&h.campus) == key(&st.campus) && !h.once)
                .find(|h| key(&h.name).contains("tuition"))
                .or_else(|| p.heads.iter().find(|h| key(&h.campus) == key(&st.campus) && !h.once));
            if let Some(h) = tuition {
                let hid = &head_ids[&(key(&st.campus), key(&h.name))];
                ins_conc.execute(params![format!("{sid}:{hid}"), sid, hid, st.concession, st.concession_reason, now])?;
            }
        }
        if st.previous_dues > 0 {
            ins_charge.execute(params![new_id(), sid, st.previous_dues, admin_id, now])?;
        }
    }
    drop(ins_conc);
    drop(ins_charge);
    let mut summary = p.summary;

    // Staff accounts
    let mut staff_ids: HashMap<String, String> = HashMap::new();
    for st in &p.staff {
        let id = new_id();
        let active = st.password.chars().count() >= 6;
        let password = if active { st.password.clone() } else { new_id() };
        let campus_id = campus_ids.get(&key(&st.campus)).cloned().unwrap_or_default();
        conn.execute(
            "INSERT INTO users (id, username, full_name, password_hash, role, active, campus_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![id, st.username, st.full_name, crate::auth::hash_password(&password)?, st.role, active as i64, campus_id, now],
        )?;
        staff_ids.insert(key(&st.username), id.clone());
        staff_ids.insert(key(&st.full_name), id);
    }

    // Monthly fee vouchers for the months the file asks for
    if let Some(from) = &p.vouchers_from {
        let to = p.vouchers_to.clone().unwrap_or_else(|| crate::db::today()[..7].to_string());
        if to >= *from {
            let months = (to[..4].parse::<i32>().unwrap_or(0) * 12 + to[5..7].parse::<i32>().unwrap_or(1))
                - (from[..4].parse::<i32>().unwrap_or(0) * 12 + from[5..7].parse::<i32>().unwrap_or(1))
                + 1;
            let due_day = crate::settings::get_i64(conn, "voucher_due_day")?.clamp(1, 28) as u32;
            for campus_id in campus_ids.values() {
                let input = crate::billing::GenerateInput {
                    period: from.clone(),
                    months: months.clamp(1, 36) as u32,
                    class_ids: vec![],
                    student_ids: vec![],
                    issue_date: format!("{from}-01"),
                    due_date: format!("{from}-{due_day:02}"),
                    due_day,
                    note: String::new(),
                    dry_run: false,
                };
                crate::billing::generate_inner(conn, &input, admin_id, campus_id)?;
            }
        }
    }

    // Payments, oldest first, applied to the oldest unpaid fee like any payment in the app
    let mut not_recorded: Vec<String> = Vec::new();
    let mut payments: Vec<&PaymentIn> = p.payments.iter().collect();
    payments.sort_by(|a, b| a.date.cmp(&b.date).then(a.line.cmp(&b.line)));
    for pay in payments {
        let Some(sid) = student_ids.get(&(key(&pay.campus), key(&pay.adm))) else { continue };
        let user = staff_ids.get(&key(&pay.received_by)).cloned().unwrap_or_else(|| admin_id.to_string());
        let wanted = digits(&pay.bank_number);
        let bank_account_id = if wanted.is_empty() {
            String::new()
        } else {
            bank_ids
                .get(&key(&pay.campus))
                .and_then(|list| list.iter().find(|(d, _)| *d == wanted || d.ends_with(&wanted) || wanted.ends_with(d.as_str())))
                .map(|(_, id)| id.clone())
                .unwrap_or_default()
        };
        let input = crate::payments::CollectInput {
            student_id: sid.clone(),
            amount: pay.amount,
            date: pay.date.clone(),
            method: pay.method.into(),
            reference: pay.reference.clone(),
            note: pay.note.clone(),
            discount: pay.discount,
            discount_reason: pay.discount_reason.clone(),
            fine: pay.fine,
            fine_invoice_ids: vec![],
            bank_account_id,
            proof: None,
        };
        match crate::payments::collect_inner(conn, &input, &user) {
            Ok(Some(pid)) if pay.cancelled => {
                conn.execute(
                    "UPDATE payments SET voided = 1, void_reason = ?1, voided_by = ?2, voided_at = ?3, updated_at = MAX(?3, updated_at + 1) WHERE id = ?4",
                    params![if pay.cancel_reason.is_empty() { "Cancelled in the old records" } else { pay.cancel_reason.as_str() }, admin_id, now, pid],
                )?;
            }
            Ok(_) => {}
            Err(e) => not_recorded.push(format!("Payments row {} ({}): {e}", pay.line, pay.adm)),
        }
    }

    // Expenses
    for e in &p.expenses {
        conn.execute(
            "INSERT INTO expenses (id, campus_id, date, category, description, amount, method, paid_to, reference, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            params![new_id(), campus_ids[&key(&e.campus)], e.date, e.category, e.details, e.amount, e.method, e.paid_to, e.reference, admin_id, now],
        )?;
    }

    let first = p.campuses.first().map(|c| campus_ids[&key(&c.name)].clone()).unwrap_or_default();
    if !not_recorded.is_empty() {
        // Shown in the Activity page, so nothing from the file goes missing without a trace.
        log_activity(conn, &first, admin_id, admin_name, "Payments from the setup file not recorded", &not_recorded.join("; "))?;
        summary.warnings.extend(not_recorded);
    }
    log_activity(
        conn,
        &first,
        admin_id,
        admin_name,
        "Set up the school from a setup file",
        &format!("{} student(s), {} payment(s), {} expense(s)", p.students.len(), p.payments.len(), p.expenses.len()),
    )?;
    Ok((first, summary))
}

/// First run: create the school from a setup file and the first administrator, then sign in.
#[tauri::command]
pub async fn setup_from_file(state: State<'_, AppState>, path: String, admin: AdminInput) -> AppResult<SessionUser> {
    if admin.username.trim().is_empty() {
        bail!("Please choose a username.");
    }
    if admin.password.chars().count() < 6 {
        bail!("The password must have at least 6 characters.");
    }
    let mut conn = state.conn();
    if crate::auth::user_count(&conn)? > 0 {
        bail!("The school is already set up. Please sign in.");
    }
    let tx = conn.transaction()?;
    let admin_id = new_id();
    let full_name = if admin.full_name.trim().is_empty() { "Administrator".to_string() } else { admin.full_name.trim().to_string() };
    let (campus_id, _) = import_into(&tx, &path, &admin_id, &full_name)?;
    let taken: i64 = tx.query_row("SELECT COUNT(*) FROM users WHERE lower(username) = lower(?1) AND deleted = 0", [admin.username.trim()], |r| r.get(0))?;
    if taken > 0 {
        bail!("The username {} is already given to a staff member in the setup file. Please choose another username.", admin.username.trim());
    }
    let now = now_ms();
    tx.execute(
        "INSERT INTO users (id, username, full_name, password_hash, role, active, campus_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'admin', 1, '', ?5, ?5)",
        params![admin_id, admin.username.trim(), full_name, crate::auth::hash_password(&admin.password)?, now],
    )?;
    meta_set(&tx, "last_campus", &campus_id)?;
    crate::db::device_code(&tx)?;
    tx.commit()?;
    let user = SessionUser { id: admin_id, username: admin.username.trim().into(), full_name, role: ADMIN.into(), home_campus: String::new(), campus_id };
    state.set_session(Some(user.clone()));
    drop(conn);
    state.sync.notify_now();
    Ok(user)
}
