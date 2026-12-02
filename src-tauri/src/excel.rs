//! Excel export (any table on screen) and student import.

use crate::db::{log, new_id, now_ms};
use crate::error::{bail, AppError, AppResult};
use crate::state::{AppState, ACCOUNTANT, VIEWER};
use crate::students::{next_admission_no_inner, upsert_student, validate_student, Student};
use calamine::{open_workbook_auto, Data, Reader};
use chrono::NaiveDate;
use rusqlite::{params, OptionalExtension};
use rust_xlsxwriter::{Format, Workbook, XlsxError};
use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

impl From<XlsxError> for AppError {
    fn from(e: XlsxError) -> Self {
        AppError::msg(format!("Excel error: {e}"))
    }
}

/// Write a table to .xlsx. Numbers stay numbers so totals work in Excel.
#[tauri::command]
pub async fn export_xlsx(
    state: State<'_, AppState>,
    path: String,
    title: String,
    subtitle: String,
    columns: Vec<String>,
    rows: Vec<Vec<serde_json::Value>>,
) -> AppResult<()> {
    let me = state.require(VIEWER)?;
    let (school, campus) = {
        let conn = state.conn();
        (crate::settings::get(&conn, "school_name")?, crate::auth::campus(&conn, &me.campus_id)?.name)
    };
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    let sheet: String = title.chars().filter(|c| !"[]:*?/\\".contains(*c)).take(31).collect();
    ws.set_name(if sheet.trim().is_empty() { "Report" } else { sheet.trim() })?;
    let title_fmt = Format::new().set_bold().set_font_size(14);
    let sub_fmt = Format::new().set_italic().set_font_color("#555555");
    let head_fmt = Format::new().set_bold().set_background_color("#E8EEF9").set_border(rust_xlsxwriter::FormatBorder::Thin);
    let num_fmt = Format::new().set_num_format("#,##0.##");
    ws.write_string_with_format(0, 0, &format!("{school}, {campus}: {title}"), &title_fmt)?;
    ws.write_string_with_format(1, 0, &subtitle, &sub_fmt)?;
    let start = 3u32;
    for (c, name) in columns.iter().enumerate() {
        ws.write_string_with_format(start, c as u16, name, &head_fmt)?;
    }
    for (r, row) in rows.iter().enumerate() {
        let rr = start + 1 + r as u32;
        for (c, v) in row.iter().enumerate() {
            let cc = c as u16;
            match v {
                serde_json::Value::Number(n) => {
                    ws.write_number_with_format(rr, cc, n.as_f64().unwrap_or(0.0), &num_fmt)?;
                }
                serde_json::Value::Null => {}
                serde_json::Value::Bool(b) => {
                    ws.write_string(rr, cc, if *b { "Yes" } else { "No" })?;
                }
                serde_json::Value::String(s) => {
                    ws.write_string(rr, cc, s)?;
                }
                other => {
                    ws.write_string(rr, cc, other.to_string())?;
                }
            }
        }
    }
    ws.set_freeze_panes(start + 1, 0)?;
    ws.autofit();
    wb.save(&path)?;
    Ok(())
}

/// Save a generated PDF (fee challans) to a place the user chose. Folders are created as needed.
#[tauri::command]
pub async fn save_pdf_file(state: State<'_, AppState>, path: String, data_base64: String) -> AppResult<()> {
    state.require(VIEWER)?;
    use base64::Engine;
    let target = std::path::PathBuf::from(&path);
    if target.extension().map(|e| e.to_ascii_lowercase() != "pdf").unwrap_or(true) {
        bail!("Only PDF files can be saved here.");
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|_| AppError::msg("The PDF could not be saved."))?;
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = target.with_extension("pdf.part");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, &target)?;
    Ok(())
}

const TEMPLATE_COLUMNS: &[&str] = &[
    "Admission No", "Student Name", "Father/Guardian Name", "Mother Name", "Gender", "Date of Birth", "Class", "Section",
    "Roll No", "Phone", "Phone 2", "Email", "Address", "Admission Date", "Family Code", "Notes",
];

#[tauri::command]
pub async fn students_template(state: State<'_, AppState>, path: String) -> AppResult<()> {
    state.require(VIEWER)?;
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    ws.set_name("Students")?;
    let head = Format::new().set_bold().set_background_color("#E8EEF9");
    for (c, name) in TEMPLATE_COLUMNS.iter().enumerate() {
        ws.write_string_with_format(0, c as u16, *name, &head)?;
    }
    let example = [
        "101", "Ayesha Khan", "Imran Khan", "Sara Khan", "Female", "2016-04-12", "Class 3", "A", "7", "03001234567", "", "",
        "House 12, Street 4", "2026-04-01", "KHAN-01", "Example row, please delete it before importing",
    ];
    for (c, v) in example.iter().enumerate() {
        ws.write_string(1, c as u16, *v)?;
    }
    ws.autofit();
    wb.save(&path)?;
    Ok(())
}

pub(crate) fn norm(h: &str) -> String {
    h.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

fn field_for(header: &str) -> Option<&'static str> {
    Some(match norm(header).as_str() {
        "admissionno" | "admissionnumber" | "admno" | "regno" | "registrationno" | "grno" => "admission_no",
        "studentname" | "name" | "student" => "name",
        "fatherguardianname" | "fathername" | "guardianname" | "father" | "guardian" | "parentname" => "father_name",
        "mothername" | "mother" => "mother_name",
        "gender" | "sex" => "gender",
        "dateofbirth" | "dob" | "birthdate" => "dob",
        "class" | "classname" | "grade" => "class",
        "section" => "section",
        "rollno" | "rollnumber" | "roll" => "roll_no",
        "phone" | "mobile" | "phoneno" | "contact" | "contactno" | "phone1" | "mobileno" => "phone",
        "phone2" | "alternatephone" | "mobile2" => "phone2",
        "email" | "emailaddress" => "email",
        "address" => "address",
        "admissiondate" | "dateofadmission" => "admission_date",
        "familycode" | "family" | "familyid" => "family_code",
        "notes" | "remarks" | "note" => "notes",
        _ => return None,
    })
}

pub(crate) fn excel_serial_to_date(v: f64) -> String {
    let base = NaiveDate::from_ymd_opt(1899, 12, 30).unwrap();
    base.checked_add_signed(chrono::Duration::days(v.floor() as i64)).map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default()
}

pub(crate) fn cell_text(d: &Data) -> String {
    match d {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => excel_serial_to_date(dt.as_f64()),
        Data::DateTimeIso(s) => s.get(..10).unwrap_or(s).to_string(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(_) => String::new(),
    }
}

/// Accepts 2026-04-01, 01/04/2026, 01-04-2026, 1.4.2026 or an Excel serial number.
pub(crate) fn normalize_date(s: &str) -> String {
    let s = s.trim();
    if s.is_empty() {
        return String::new();
    }
    for f in ["%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y/%m/%d", "%d %b %Y", "%d-%b-%Y"] {
        if let Ok(d) = NaiveDate::parse_from_str(s, f) {
            return d.format("%Y-%m-%d").to_string();
        }
    }
    if let Ok(n) = s.parse::<f64>() {
        if n > 1000.0 && n < 80000.0 {
            return excel_serial_to_date(n);
        }
    }
    String::new()
}

fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' => quoted = true,
                ',' => row.push(std::mem::take(&mut field)),
                '\r' => {}
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                }
                _ => field.push(c),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

fn read_rows(path: &str) -> AppResult<Vec<Vec<String>>> {
    if path.to_lowercase().ends_with(".csv") {
        let bytes = std::fs::read(path)?;
        return Ok(parse_csv(&String::from_utf8_lossy(&bytes)));
    }
    let mut wb = open_workbook_auto(path).map_err(|e| AppError::msg(format!("Could not open the file: {e}")))?;
    let range = match wb.worksheet_range_at(0) {
        Some(r) => r.map_err(|e| AppError::msg(format!("Could not read the first sheet: {e}")))?,
        None => bail!("The file has no sheets."),
    };
    Ok(range.rows().map(|r| r.iter().map(cell_text).collect()).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: i64,
    pub skipped: i64,
    pub created_classes: Vec<String>,
    pub errors: Vec<String>,
}

#[tauri::command]
pub async fn import_students(state: State<'_, AppState>, path: String) -> AppResult<ImportResult> {
    let me = state.require(ACCOUNTANT)?;
    let rows = read_rows(&path)?;
    // The header is the first row containing a "name" column.
    let Some(header_idx) = rows.iter().position(|r| r.iter().any(|h| field_for(h) == Some("name"))) else {
        bail!("This file has no Student Name column. Please use the template file.");
    };
    let map: HashMap<usize, &'static str> = rows[header_idx].iter().enumerate().filter_map(|(i, h)| field_for(h).map(|f| (i, f))).collect();
    if !map.values().any(|f| *f == "class") {
        bail!("This file has no Class column. Please use the template file.");
    }

    let mut conn = state.conn();
    let tx = conn.transaction()?;
    let mut result = ImportResult { imported: 0, skipped: 0, created_classes: vec![], errors: vec![] };
    let mut class_ids: HashMap<String, String> = {
        let mut stmt = tx.prepare("SELECT id, name FROM classes WHERE deleted = 0 AND campus_id = ?1")?;
        let m = stmt
            .query_map([&me.campus_id], |r| Ok((r.get::<_, String>(1)?.to_lowercase(), r.get::<_, String>(0)?)))?
            .collect::<Result<HashMap<_, _>, _>>()?;
        m
    };
    for (n, row) in rows.iter().enumerate().skip(header_idx + 1) {
        let line = n + 1;
        let get = |field: &str| -> String {
            map.iter().find(|(_, f)| **f == field).and_then(|(i, _)| row.get(*i)).cloned().unwrap_or_default().trim().to_string()
        };
        let name = get("name");
        if name.is_empty() {
            if row.iter().any(|c| !c.trim().is_empty()) {
                result.skipped += 1;
                result.errors.push(format!("Row {line}: the student name is empty, so this row was skipped."));
            }
            continue;
        }
        let class = get("class");
        if class.is_empty() {
            result.skipped += 1;
            result.errors.push(format!("Row {line} ({name}): the class is empty, so this row was skipped."));
            continue;
        }
        let class_id = match class_ids.get(&class.to_lowercase()) {
            Some(id) => id.clone(),
            None => {
                let id = new_id();
                let order: i64 =
                    tx.query_row("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM classes WHERE campus_id = ?1", [&me.campus_id], |r| r.get(0))?;
                let now = now_ms();
                tx.execute(
                    "INSERT INTO classes (id, campus_id, name, sections, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, '', ?4, ?5, ?5)",
                    params![id, me.campus_id, class, order, now],
                )?;
                class_ids.insert(class.to_lowercase(), id.clone());
                result.created_classes.push(class.clone());
                id
            }
        };
        let mut adm = get("admission_no");
        if !adm.is_empty() {
            let exists: Option<String> = tx
                .query_row(
                    "SELECT name FROM students WHERE deleted = 0 AND campus_id = ?2 AND lower(admission_no) = lower(?1)",
                    params![adm, me.campus_id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(existing) = exists {
                result.skipped += 1;
                result.errors.push(format!("Row {line} ({name}): admission no. {adm} already belongs to {existing}, so this row was skipped."));
                continue;
            }
        } else {
            adm = next_admission_no_inner(&tx, &me.campus_id)?;
        }
        let gender = match get("gender").to_lowercase().as_str() {
            "m" | "male" | "boy" => "Male".to_string(),
            "f" | "female" | "girl" => "Female".to_string(),
            "" => String::new(),
            other => other.to_string(),
        };
        let section = get("section");
        if !section.is_empty() {
            // Keep the class's section list complete.
            let secs: String = tx.query_row("SELECT sections FROM classes WHERE id = ?1", [&class_id], |r| r.get(0))?;
            if !secs.split(',').any(|s| s.trim().eq_ignore_ascii_case(&section)) {
                let new = if secs.trim().is_empty() { section.clone() } else { format!("{secs},{section}") };
                tx.execute("UPDATE classes SET sections = ?1, updated_at = MAX(?2, updated_at + 1) WHERE id = ?3", params![new, now_ms(), class_id])?;
            }
        }
        let s = Student {
            id: String::new(),
            admission_no: adm,
            roll_no: get("roll_no"),
            name: name.clone(),
            father_name: get("father_name"),
            mother_name: get("mother_name"),
            gender,
            dob: normalize_date(&get("dob")),
            phone: get("phone"),
            phone2: get("phone2"),
            email: get("email"),
            address: get("address"),
            class_id,
            section,
            admission_date: {
                let d = normalize_date(&get("admission_date"));
                if d.is_empty() { crate::db::today() } else { d }
            },
            status: "active".into(),
            family_code: get("family_code"),
            notes: get("notes"),
            campus_id: me.campus_id.clone(),
            fee_start: String::new(),
        };
        if let Err(e) = validate_student(&tx, &s) {
            result.skipped += 1;
            result.errors.push(format!("Row {line} ({name}): {e}"));
            continue;
        }
        upsert_student(&tx, &s)?;
        result.imported += 1;
    }
    log(&tx, &me, "Imported students", &format!("{} imported, {} skipped", result.imported, result.skipped))?;
    tx.commit()?;
    drop(conn);
    state.sync.notify_change();
    Ok(result)
}
