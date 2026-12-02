//! Makes a dummy `SmartSchoolFees-Setup.xlsx` for testing: two campuses with 1,500 students each,
//! fee vouchers from August to November 2026, and a payment history in deliberately mixed states
//! (paid on time, paid late with a fine, part paid, behind, never paid, paid in advance, discounts,
//! cancelled receipts, bank transfers), plus expenses and staff accounts.
//!
//!     cargo run --example make_setup_file -- <output folder> [students per campus]
//!
//! Every value is made up. The same seed always produces the same file. A second file,
//! `expected.csv`, lists what each student should owe once the file is loaded, for the audit test.

use rust_xlsxwriter::{Format, Workbook, Worksheet};
use std::fmt::Write as _;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn range(&mut self, lo: i64, hi: i64) -> i64 {
        lo + self.below((hi - lo + 1) as u64) as i64
    }
    fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T {
        &v[self.below(v.len() as u64) as usize]
    }
    fn chance(&mut self, percent: u64) -> bool {
        self.below(100) < percent
    }
}

const BOYS: &[&str] = &[
    "Ahmed", "Ali", "Hassan", "Hussain", "Usman", "Bilal", "Hamza", "Zain", "Ayaan", "Abdullah", "Saad", "Faizan", "Arham", "Rayyan",
    "Mustafa", "Ibrahim", "Taha", "Daniyal", "Shayan", "Rehan", "Imran", "Kashif", "Fahad", "Junaid", "Arsalan", "Sameer", "Waleed",
    "Haris", "Muneeb", "Talha", "Asad", "Owais", "Zohaib", "Moiz", "Anas", "Huzaifa", "Shahzaib", "Noman", "Adeel", "Sohail",
];
const GIRLS: &[&str] = &[
    "Ayesha", "Fatima", "Zainab", "Maryam", "Hira", "Sana", "Aleena", "Hania", "Iqra", "Areeba", "Mahnoor", "Laiba", "Eman", "Anaya",
    "Khadija", "Rida", "Mehwish", "Noor", "Alishba", "Hafsa", "Javeria", "Kinza", "Minahil", "Sidra", "Amna", "Aiza", "Dua", "Inaya",
    "Zoya", "Rabia", "Mariam", "Saba", "Fiza", "Muskan", "Hareem", "Anum", "Bushra", "Nimra", "Sundas", "Tooba",
];
const SURNAMES: &[&str] = &[
    "Khan", "Memon", "Shaikh", "Soomro", "Qureshi", "Abbasi", "Siddiqui", "Baloch", "Jatoi", "Channa", "Bhutto", "Laghari", "Talpur",
    "Rajput", "Ansari", "Malik", "Chandio", "Mirza", "Syed", "Arain", "Junejo", "Pathan", "Butt", "Hashmi", "Kazmi", "Mangi",
];
const FATHERS: &[&str] = &[
    "Muhammad", "Abdul Rehman", "Ghulam Mustafa", "Abdul Ghafoor", "Nadeem", "Tariq", "Javed", "Shahid", "Khalid", "Rashid", "Asif",
    "Zafar", "Naveed", "Waseem", "Farooq", "Aftab", "Sajid", "Arif", "Anwar", "Iqbal", "Saleem", "Pervez", "Mushtaq", "Riaz", "Shakeel",
];
const MOTHERS: &[&str] = &["Shazia", "Nusrat", "Rubina", "Samina", "Farzana", "Nasreen", "Shabana", "Kiran", "Uzma", "Asma", "Sadia", "Rehana"];
const AREAS_JAM: &[&str] = &[
    "Mehran University Housing Society, Jamshoro", "Jamshoro Colony", "Sindh University Colony, Jamshoro", "Petaro Road, Jamshoro",
    "Kotri", "Bhola Khan Colony, Kotri", "Darya Khan Road, Jamshoro",
];
const AREAS_HYD: &[&str] = &[
    "Qasimabad, Hyderabad", "Latifabad Unit 6, Hyderabad", "Latifabad Unit 9, Hyderabad", "Citizen Colony, Hyderabad",
    "Saddar, Hyderabad", "Wahdat Colony, Hyderabad", "Gulistan-e-Sajjad, Hyderabad", "Naseem Nagar, Hyderabad",
];
const CLASSES: &[(&str, &str, u32, i64)] = &[
    // class, sections, typical age, tuition (Rs) for new admissions this year
    ("Playgroup", "A,B", 3, 3500),
    ("Nursery", "A,B", 4, 3800),
    ("Prep", "A,B", 5, 4000),
    ("Class 1", "A,B,C", 6, 4300),
    ("Class 2", "A,B,C", 7, 4500),
    ("Class 3", "A,B,C", 8, 4700),
    ("Class 4", "A,B", 9, 5000),
    ("Class 5", "A,B", 10, 5200),
    ("Class 6", "A,B", 11, 5500),
    ("Class 7", "A,B", 12, 5800),
    ("Class 8", "A,B", 13, 6000),
    ("Class 9", "A,B", 14, 6500),
    ("Class 10", "A,B", 15, 7000),
];
const CAMPUSES: [(&str, &str, &str, &str); 2] = [
    ("Jamshoro Campus", "JAM", "House No. B-17/16, Mehran University Housing Society, Jamshoro, Hyderabad", "022-2110077, 0300-2211198, 0302-8239495"),
    ("Second Campus (sample)", "SEC", "Sample address, Qasimabad, Hyderabad", "022-0000000"),
];
const BANKS: [(usize, &str, &str, &str, &str, &str); 3] = [
    (0, "Meezan Bank", "The Smart School Jamshoro (sample)", "0101-0000000001", "PK00MEZN0000010100000001", "Jamshoro"),
    (0, "HBL", "The Smart School Jamshoro (sample)", "1234-00000002", "PK00HABB0000123400000002", "Hyderabad Saddar"),
    (1, "Bank Alfalah", "The Smart School Second Campus (sample)", "5555-0000000003", "PK00ALFH0000555500000003", "Qasimabad"),
];
/// The months vouchers are made for, and the day the history stops.
const PERIODS: [&str; 4] = ["2026-08", "2026-09", "2026-10", "2026-11"];
const LAST_DAY: &str = "2026-11-13";
const DUE_DAY: i64 = 10;
const LATE_FINE: i64 = 300;
/// Dummy staff accounts. The password below is for this test file only.
const STAFF_PASSWORD: &str = "Smart@2026";

fn header(ws: &mut Worksheet, cols: &[&str], bold: &Format) {
    for (i, c) in cols.iter().enumerate() {
        ws.write_string_with_format(0, i as u16, *c, bold).unwrap();
    }
}

fn annual_charges(class_idx: usize) -> i64 {
    5000 + 500 * (class_idx / 2) as i64
}
fn lab_fee(class_idx: usize) -> i64 {
    if class_idx >= 5 { 500 } else { 0 }
}

struct Stu {
    campus: usize,
    adm: String,
    name: String,
    class_idx: usize,
    tuition: i64,
    concession: i64,
    transport: i64,
    previous_dues: i64,
    start: String,
    studying: bool,
}

impl Stu {
    /// Monthly fee after concession, without the August annual charges.
    fn monthly(&self) -> i64 {
        self.tuition - self.tuition * self.concession / 100 + lab_fee(self.class_idx) + self.transport
    }
    /// (period, amount) of every voucher the app should make for this student.
    fn vouchers(&self) -> Vec<(&'static str, i64)> {
        if !self.studying {
            return vec![];
        }
        let mut out = Vec::new();
        for p in PERIODS {
            if p < self.start.as_str() {
                continue;
            }
            let mut amount = self.monthly();
            if p == "2026-08" {
                amount += annual_charges(self.class_idx);
            }
            if out.is_empty() {
                amount += self.previous_dues;
            }
            out.push((p, amount));
        }
        out
    }
}

#[derive(Default, Clone)]
struct Pay {
    campus: usize,
    adm: String,
    date: String,
    amount: i64,
    method: String,
    bank: String,
    reference: String,
    received_by: String,
    fine: i64,
    discount: i64,
    discount_reason: String,
    note: String,
    cancelled: bool,
    cancel_reason: String,
}

fn date_in(rng: &mut Rng, period: &str, from_day: i64, to_day: i64) -> String {
    let last = if period == &LAST_DAY[..7] { LAST_DAY[8..].parse::<i64>().unwrap() } else { 28 };
    let to = to_day.min(last);
    let from = from_day.min(to);
    format!("{period}-{:02}", rng.range(from, to))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = args.get(1).cloned().unwrap_or_else(|| ".".into());
    let per_campus: u64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(1500);
    let folder = std::path::Path::new(&out);
    let path = folder.join("SmartSchoolFees-Setup.xlsx");
    let mut rng = Rng(0x5eed_1234_abcd_9876);
    let mut wb = Workbook::new();
    let bold = Format::new().set_bold().set_background_color("#FBDFE2");

    // ---------------- School, campuses, banks, fees, classes ----------------
    {
        let ws = wb.add_worksheet().set_name("School").unwrap();
        header(ws, &["Setting", "Value"], &bold);
        let rows = [
            ("School name", "The Smart School"),
            ("Currency", "Rs."),
            ("Session starts in", "August"),
            ("Academic session", "2026-27"),
            ("Fee due day", "10"),
            ("Late fine type", "Fixed"),
            ("Late fine amount", "300"),
            ("Highest late fine", "1000"),
            ("WhatsApp country code", "92"),
            ("Make fee vouchers from", "August 2026"),
            ("Make fee vouchers up to", "November 2026"),
        ];
        for (i, (k, v)) in rows.iter().enumerate() {
            ws.write_string(i as u32 + 1, 0, *k).unwrap();
            ws.write_string(i as u32 + 1, 1, *v).unwrap();
        }
        ws.autofit();
    }
    {
        let ws = wb.add_worksheet().set_name("Campuses").unwrap();
        header(ws, &["Campus", "Code", "Address", "Phone", "Email"], &bold);
        for (i, (n, c, a, p)) in CAMPUSES.iter().enumerate() {
            let r = i as u32 + 1;
            ws.write_string(r, 0, *n).unwrap();
            ws.write_string(r, 1, *c).unwrap();
            ws.write_string(r, 2, *a).unwrap();
            ws.write_string(r, 3, *p).unwrap();
        }
        ws.autofit();
    }
    {
        let ws = wb.add_worksheet().set_name("Bank accounts").unwrap();
        header(ws, &["Campus", "Bank name", "Account title", "Account number", "IBAN", "Branch"], &bold);
        for (i, b) in BANKS.iter().enumerate() {
            let r = i as u32 + 1;
            for (c, v) in [CAMPUSES[b.0].0, b.1, b.2, b.3, b.4, b.5].iter().enumerate() {
                ws.write_string(r, c as u16, *v).unwrap();
            }
        }
        ws.autofit();
    }
    let fee_types = [
        ("Tuition Fee", "Monthly", ""),
        ("Admission Fee", "One time", ""),
        ("Annual Charges", "Monthly", "August"),
        ("Examination Fee", "Monthly", "December, May"),
        ("Computer Lab Fee", "Monthly", ""),
        ("Transport Fee", "Monthly", ""),
    ];
    {
        let ws = wb.add_worksheet().set_name("Fee types").unwrap();
        header(ws, &["Campus", "Fee type", "Charged", "Months"], &bold);
        for (i, (n, c, m)) in fee_types.iter().enumerate() {
            let r = i as u32 + 1;
            ws.write_string(r, 1, *n).unwrap();
            ws.write_string(r, 2, *c).unwrap();
            ws.write_string(r, 3, *m).unwrap();
        }
        ws.autofit();
    }
    {
        let ws = wb.add_worksheet().set_name("Classes").unwrap();
        header(ws, &["Campus", "Class", "Sections", "Order"], &bold);
        let mut r = 1;
        for (campus, ..) in &CAMPUSES {
            for (i, (c, s, ..)) in CLASSES.iter().enumerate() {
                ws.write_string(r, 0, *campus).unwrap();
                ws.write_string(r, 1, *c).unwrap();
                ws.write_string(r, 2, *s).unwrap();
                ws.write_number(r, 3, i as f64 + 1.0).unwrap();
                r += 1;
            }
        }
        ws.autofit();
    }
    {
        let ws = wb.add_worksheet().set_name("Class fees").unwrap();
        header(ws, &["Campus", "Class", "Tuition Fee", "Admission Fee", "Annual Charges", "Examination Fee", "Computer Lab Fee", "Transport Fee"], &bold);
        let mut r = 1;
        for (ci, (campus, ..)) in CAMPUSES.iter().enumerate() {
            for (i, (c, _, _, tuition)) in CLASSES.iter().enumerate() {
                let t = tuition - if ci == 1 { 300 } else { 0 };
                ws.write_string(r, 0, *campus).unwrap();
                ws.write_string(r, 1, *c).unwrap();
                ws.write_number(r, 2, t as f64).unwrap();
                ws.write_number(r, 3, 10000.0 + 1000.0 * (i / 3) as f64).unwrap();
                ws.write_number(r, 4, annual_charges(i) as f64).unwrap();
                ws.write_number(r, 5, if i < 3 { 1000.0 } else { 1500.0 }).unwrap();
                if lab_fee(i) > 0 {
                    ws.write_number(r, 6, lab_fee(i) as f64).unwrap();
                }
                r += 1;
            }
        }
        ws.autofit();
    }

    // ---------------- Students ----------------
    let mut students: Vec<Stu> = Vec::new();
    {
        let ws = wb.add_worksheet().set_name("Students").unwrap();
        let cols = [
            "Campus", "Admission No", "Student Name", "Father/Guardian Name", "Mother Name", "Gender", "Date of Birth", "Class", "Section",
            "Roll No", "Phone", "Phone 2", "Email", "Address", "Admission Date", "Fees Start Month", "Family Code", "Status",
            "Previous Dues", "Concession %", "Concession Reason", "Notes", "Tuition Fee", "Transport Fee",
        ];
        header(ws, &cols, &bold);
        let mut r = 1u32;
        for (ci, (campus, ..)) in CAMPUSES.iter().enumerate() {
            let areas = if ci == 0 { AREAS_JAM } else { AREAS_HYD };
            let mut family: Vec<(String, String, String, String, String)> = Vec::new(); // code, surname, father, phone, address
            let mut roll: std::collections::HashMap<(usize, String), u32> = Default::default();
            for n in 0..per_campus {
                let ci_class = rng.below(CLASSES.len() as u64) as usize;
                let class = CLASSES[ci_class];
                let sections: Vec<&str> = class.1.split(',').collect();
                let section = rng.pick(&sections).to_string();
                let girl = rng.chance(48);
                let first = if girl { *rng.pick(GIRLS) } else { *rng.pick(BOYS) };
                // About 1 in 6 students has a brother or sister already listed.
                let (code, surname, father, phone, address) = if !family.is_empty() && rng.chance(16) {
                    let f = family[rng.below(family.len() as u64) as usize].clone();
                    if f.0.is_empty() {
                        let code = format!("{}-{:04}", if ci == 0 { "JAM" } else { "SEC" }, family.len());
                        (code, f.1, f.2, f.3, f.4)
                    } else {
                        f
                    }
                } else {
                    let surname = rng.pick(SURNAMES).to_string();
                    let father = format!("{} {}", rng.pick(FATHERS), surname);
                    let phone = format!("03{}{}-{:07}", rng.below(5), rng.below(10), rng.below(10_000_000));
                    let address = format!("House {}, Street {}, {}", 1 + rng.below(400), 1 + rng.below(30), rng.pick(areas));
                    let f = (String::new(), surname, father, phone, address);
                    family.push(f.clone());
                    f
                };
                if !code.is_empty() {
                    family.push((code.clone(), surname.clone(), father.clone(), phone.clone(), address.clone()));
                }
                // Admission between 2019 and November 2026; students admitted earlier pay less.
                // About one in eight joined during this session (September to November 2026).
                let (year, month) = if rng.chance(12) {
                    (2026, 9 + rng.below(3) as u32)
                } else {
                    let y = 2019 + rng.below(8) as u32;
                    (y, if y == 2026 { 1 + rng.below(8) as u32 } else { 1 + rng.below(12) as u32 })
                };
                let day = 1 + rng.below(28) as u32;
                let years_ago = 2026 - year as i64;
                let tuition = class.3 - if ci == 1 { 300 } else { 0 } - 200 * years_ago;
                let birth_year = 2026 - class.2 - rng.below(2) as u32;
                let status = if rng.chance(2) { "Left" } else if ci_class == CLASSES.len() - 1 && rng.chance(3) { "Passed out" } else { "Studying" };
                let rn = roll.entry((ci_class, section.clone())).or_insert(0);
                *rn += 1;
                let adm = format!("{}", if ci == 0 { 10001 } else { 20001 } + n);
                let name = format!("{first} {surname}");
                let previous_dues = if rng.chance(8) { 1000 * (1 + rng.below(15) as i64) } else { 0 };
                let concession = if rng.chance(5) { [10, 25, 50, 100][rng.below(4) as usize] } else { 0 };
                let transport = if rng.chance(30) { 2000 + 500 * rng.below(4) as i64 } else { 0 };
                let values: Vec<String> = vec![
                    campus.to_string(),
                    adm.clone(),
                    name.clone(),
                    father.clone(),
                    format!("{} {}", rng.pick(MOTHERS), surname),
                    if girl { "Female".into() } else { "Male".into() },
                    format!("{birth_year:04}-{:02}-{:02}", 1 + rng.below(12), 1 + rng.below(28)),
                    class.0.to_string(),
                    section.clone(),
                    rn.to_string(),
                    phone.clone(),
                    if rng.chance(30) { format!("03{}{}-{:07}", rng.below(5), rng.below(10), rng.below(10_000_000)) } else { String::new() },
                    if rng.chance(20) { format!("{}.{}{}@example.com", first.to_lowercase(), surname.to_lowercase(), rng.below(100)) } else { String::new() },
                    address.clone(),
                    format!("{year:04}-{month:02}-{day:02}"),
                    format!("{year:04}-{month:02}"),
                    code.clone(),
                    status.into(),
                    if previous_dues > 0 { previous_dues.to_string() } else { String::new() },
                    if concession > 0 { concession.to_string() } else { String::new() },
                    String::new(),
                    if rng.chance(3) { "Allergic to peanuts".into() } else { String::new() },
                    tuition.to_string(),
                    if transport > 0 { transport.to_string() } else { String::new() },
                ];
                for (c, v) in values.iter().enumerate() {
                    if v.is_empty() {
                        continue;
                    }
                    let col = c as u16;
                    if c == 18 || c == 19 || c == 22 || c == 23 {
                        ws.write_number(r, col, v.parse::<f64>().unwrap()).unwrap();
                    } else {
                        ws.write_string(r, col, v).unwrap();
                    }
                }
                if concession > 0 {
                    let reason = match concession {
                        100 => "Orphan scholarship",
                        50 => "Teacher's child",
                        25 => "Sibling discount",
                        _ => "Merit",
                    };
                    ws.write_string(r, 20, reason).unwrap();
                }
                students.push(Stu {
                    campus: ci,
                    adm,
                    name,
                    class_idx: ci_class,
                    tuition,
                    concession,
                    transport,
                    previous_dues,
                    start: format!("{year:04}-{month:02}"),
                    studying: status == "Studying",
                });
                r += 1;
            }
        }
        ws.set_freeze_panes(1, 0).unwrap();
        ws.autofit();
    }

    // ---------------- Staff ----------------
    let staff = [
        ("Accounts Office Jamshoro", "acc.jam", "Accountant", CAMPUSES[0].0, STAFF_PASSWORD),
        ("Accounts Office Second Campus", "acc.sec", "Accountant", CAMPUSES[1].0, STAFF_PASSWORD),
        ("Chief Executive (sample)", "ceo", "Administrator", "", STAFF_PASSWORD),
        ("Auditor (sample)", "auditor", "View only", "", STAFF_PASSWORD),
        ("Former Clerk (sample)", "clerk.old", "Accountant", CAMPUSES[0].0, ""),
    ];
    {
        let ws = wb.add_worksheet().set_name("Staff").unwrap();
        header(ws, &["Full name", "Username", "Role", "Campus", "Temporary password"], &bold);
        for (i, s) in staff.iter().enumerate() {
            let r = i as u32 + 1;
            for (c, v) in [s.0, s.1, s.2, s.3, s.4].iter().enumerate() {
                if !v.is_empty() {
                    ws.write_string(r, c as u16, *v).unwrap();
                }
            }
        }
        ws.autofit();
    }

    // ---------------- Payments ----------------
    let mut pays: Vec<Pay> = Vec::new();
    let mut kinds: std::collections::BTreeMap<&str, usize> = Default::default();
    let mut expected = String::from("campus,admission_no,name,kind,vouchers,billed,paid,balance\n");
    for st in &students {
        let v = st.vouchers();
        let kind = if v.is_empty() {
            "no vouchers"
        } else if v.iter().all(|x| x.1 == 0) {
            "nothing to pay"
        } else if st.monthly() == 0 {
            // Full scholarship: only August's annual charges or old dues to pay, so no advance either.
            "up to date"
        } else {
            match rng.below(100) {
                0..=49 => "up to date",
                50..=61 => "missed November",
                62..=73 => "part paid",
                74..=83 => "behind",
                84..=89 => "advance",
                90..=93 => "paid at once",
                94..=96 => "discount",
                97..=98 => "cancelled receipt",
                _ => "paid extra",
            }
        };
        *kinds.entry(kind).or_default() += 1;
        let mut mine: Vec<Pay> = Vec::new();
        let mut fines = 0i64;
        let mut discounts = 0i64;
        let base = |rng: &mut Rng, date: String, amount: i64| -> Pay {
            let mut p = Pay { campus: st.campus, adm: st.adm.clone(), date, amount, ..Default::default() };
            match rng.below(100) {
                0..=59 => {
                    p.method = "Cash".into();
                    p.received_by = if p.date.as_str() < "2026-09-01" && st.campus == 0 && rng.chance(30) {
                        "clerk.old".into()
                    } else {
                        staff[st.campus].1.into()
                    };
                }
                60..=87 => {
                    let accounts: Vec<_> = BANKS.iter().filter(|b| b.0 == st.campus).collect();
                    p.method = "Bank transfer".into();
                    p.bank = rng.pick(&accounts).3.into();
                    p.reference = format!("FT{:010}", rng.below(10_000_000_000));
                    p.received_by = if rng.chance(50) { "ceo".into() } else { String::new() };
                }
                88..=95 => {
                    p.method = if rng.chance(50) { "Easypaisa".into() } else { "JazzCash".into() };
                    p.reference = format!("{:011}", rng.below(100_000_000_000));
                    p.received_by = staff[st.campus].1.into();
                }
                _ => {
                    p.method = "Cheque".into();
                    p.reference = format!("Cheque {:06}", rng.below(1_000_000));
                    p.received_by = staff[st.campus].1.into();
                }
            }
            if rng.chance(10) {
                p.note = (*rng.pick(&["Paid by father", "Paid by mother", "Paid by uncle", "Sent with the student", "Parent visited office"])).into();
            }
            p
        };
        // Pays one voucher in its own month; after the due day a late fine is usually added.
        let on_time = |rng: &mut Rng, mine: &mut Vec<Pay>, fines: &mut i64, period: &str, due: i64| {
            if due <= 0 {
                return;
            }
            let date = if rng.chance(75) { date_in(rng, period, 1, DUE_DAY) } else { date_in(rng, period, DUE_DAY + 1, 28) };
            let late = date[8..].parse::<i64>().unwrap() > DUE_DAY;
            let fine = if late && rng.chance(70) { LATE_FINE } else { 0 };
            let mut p = base(rng, date, due + fine);
            p.fine = fine;
            *fines += fine;
            mine.push(p);
        };
        match kind {
            "up to date" => {
                for (p, d) in &v {
                    on_time(&mut rng, &mut mine, &mut fines, p, *d);
                }
            }
            "missed November" => {
                for (p, d) in &v[..v.len() - 1] {
                    on_time(&mut rng, &mut mine, &mut fines, p, *d);
                }
            }
            "part paid" => {
                for (p, d) in &v {
                    if *d > 0 && rng.chance(80) {
                        let part = (d * rng.range(40, 80) / 100 / 100 * 100).max(100);
                        let date = date_in(&mut rng, p, 1, 28);
                        mine.push(base(&mut rng, date, part));
                    }
                }
            }
            "behind" => {
                if v.len() > 1 && rng.chance(50) {
                    let (p, d) = v[0];
                    on_time(&mut rng, &mut mine, &mut fines, p, d);
                }
            }
            "advance" => {
                let months_ahead = rng.range(1, 2);
                if rng.chance(50) {
                    let total: i64 = v.iter().map(|x| x.1).sum::<i64>() + st.monthly() * months_ahead;
                    let date = date_in(&mut rng, v[0].0, 1, DUE_DAY);
                    let mut p = base(&mut rng, date, total);
                    p.note = "Paid in advance".into();
                    mine.push(p);
                } else {
                    for (p, d) in &v[..v.len() - 1] {
                        on_time(&mut rng, &mut mine, &mut fines, p, *d);
                    }
                    let (p, d) = v[v.len() - 1];
                    let date = date_in(&mut rng, p, 1, DUE_DAY);
                    let mut x = base(&mut rng, date, d + st.monthly() * months_ahead);
                    x.note = "Paid in advance".into();
                    mine.push(x);
                }
            }
            "paid at once" => {
                let total: i64 = v.iter().map(|x| x.1).sum();
                let date = date_in(&mut rng, "2026-11", 1, 13);
                let mut p = base(&mut rng, date, total);
                if rng.chance(50) {
                    p.discount = 500;
                    p.amount -= 500;
                    p.discount_reason = "Paid the whole term at once".into();
                    discounts += 500;
                }
                if p.amount > 0 {
                    mine.push(p);
                }
            }
            "discount" => {
                let at = rng.below(v.len() as u64) as usize;
                for (i, (p, d)) in v.iter().enumerate() {
                    if i == at && *d > 1000 {
                        let disc = (rng.range(5, 15) * 100).min(d - 100);
                        let date = date_in(&mut rng, p, 1, DUE_DAY);
                        let mut x = base(&mut rng, date, d - disc);
                        x.discount = disc;
                        x.discount_reason = (*rng.pick(&["Hardship", "Sibling adjustment", "Principal's approval"])).into();
                        discounts += disc;
                        mine.push(x);
                    } else {
                        on_time(&mut rng, &mut mine, &mut fines, p, *d);
                    }
                }
            }
            "cancelled receipt" => {
                let at = rng.below(v.len() as u64) as usize;
                for (i, (p, d)) in v.iter().enumerate() {
                    if i == at && *d > 0 {
                        let date = date_in(&mut rng, p, 1, DUE_DAY);
                        let wrong_amount = if rng.chance(50) { d * 10 } else { d + 1000 };
                        let mut wrong = base(&mut rng, date.clone(), wrong_amount);
                        wrong.cancelled = true;
                        wrong.cancel_reason = "Wrong amount typed".into();
                        let mut right = wrong.clone();
                        right.amount = *d;
                        right.cancelled = false;
                        right.cancel_reason.clear();
                        mine.push(wrong);
                        mine.push(right);
                    } else {
                        on_time(&mut rng, &mut mine, &mut fines, p, *d);
                    }
                }
            }
            "paid extra" => {
                for (p, d) in &v {
                    on_time(&mut rng, &mut mine, &mut fines, p, *d);
                }
                if let Some(last) = mine.last_mut() {
                    last.amount += 1000;
                    last.note = "Paid Rs 1,000 extra, kept as advance".into();
                }
            }
            _ => {}
        }
        let billed: i64 = v.iter().map(|x| x.1).sum::<i64>() + fines - discounts;
        let paid: i64 = mine.iter().filter(|p| !p.cancelled).map(|p| p.amount).sum();
        let _ = writeln!(
            expected,
            "{},{},{},{},{},{},{},{}",
            CAMPUSES[st.campus].1,
            st.adm,
            st.name,
            kind,
            v.len(),
            billed,
            paid,
            billed - paid
        );
        pays.extend(mine);
    }
    pays.sort_by(|a, b| a.date.cmp(&b.date));
    {
        let ws = wb.add_worksheet().set_name("Payments").unwrap();
        header(
            ws,
            &[
                "Campus", "Admission No", "Date", "Amount", "Paid by", "Bank account number", "Reference", "Received by", "Late fine", "Discount",
                "Discount reason", "Note", "Cancelled", "Cancel reason",
            ],
            &bold,
        );
        for (i, p) in pays.iter().enumerate() {
            let r = i as u32 + 1;
            ws.write_string(r, 0, CAMPUSES[p.campus].0).unwrap();
            ws.write_string(r, 1, &p.adm).unwrap();
            ws.write_string(r, 2, &p.date).unwrap();
            ws.write_number(r, 3, p.amount as f64).unwrap();
            ws.write_string(r, 4, &p.method).unwrap();
            for (c, v) in [(5, &p.bank), (6, &p.reference), (7, &p.received_by), (10, &p.discount_reason), (11, &p.note), (13, &p.cancel_reason)] {
                if !v.is_empty() {
                    ws.write_string(r, c, v).unwrap();
                }
            }
            if p.fine > 0 {
                ws.write_number(r, 8, p.fine as f64).unwrap();
            }
            if p.discount > 0 {
                ws.write_number(r, 9, p.discount as f64).unwrap();
            }
            if p.cancelled {
                ws.write_string(r, 12, "Yes").unwrap();
            }
        }
        ws.set_freeze_panes(1, 0).unwrap();
        ws.autofit();
    }

    // ---------------- Expenses ----------------
    let mut exps: Vec<(usize, String, &str, String, i64, &str, &str, String)> = Vec::new();
    for ci in 0..CAMPUSES.len() {
        let big = if ci == 0 { 1.0 } else { 0.7 };
        let scale = |x: i64| ((x as f64 * big) / 100.0).round() as i64 * 100;
        for (mi, p) in PERIODS.iter().enumerate() {
            let prev = ["July", "August", "September", "October"][mi];
            exps.push((ci, format!("{p}-03"), "Salaries", format!("Staff salaries for {prev}"), scale(1_250_000), "Bank transfer", "Teaching and office staff", format!("SAL-{p}")));
            if *p != "2026-11" {
                exps.push((ci, date_in(&mut rng, p, 15, 22), "Electricity", "HESCO electricity bill".into(), scale(rng.range(450, 750) * 100), "Bank transfer", "HESCO", format!("HESCO-{p}")));
                exps.push((ci, date_in(&mut rng, p, 15, 25), "Gas", "SSGC gas bill".into(), rng.range(20, 60) * 100, "Cash", "SSGC", String::new()));
            }
            exps.push((ci, date_in(&mut rng, p, 5, 12), "Internet & Phone", "PTCL internet and phone".into(), 6500, "Online", "PTCL", String::new()));
            for _ in 0..rng.range(1, 3) {
                exps.push((ci, date_in(&mut rng, p, 1, 28), "Stationery", (*rng.pick(&["Registers and chalk", "Printer paper and toner", "Exam papers printing", "Markers and files"])).into(), rng.range(50, 300) * 100, "Cash", "City Book Depot", String::new()));
            }
            for _ in 0..rng.range(2, 4) {
                exps.push((ci, date_in(&mut rng, p, 1, 28), "Transport & Fuel", "Diesel for school vans".into(), rng.range(80, 150) * 100, "Cash", "PSO Petrol Pump", String::new()));
            }
            if rng.chance(70) {
                exps.push((ci, date_in(&mut rng, p, 1, 28), "Maintenance & Repairs", (*rng.pick(&["Fan and light repair", "Plumbing work", "Paint touch-up", "Water cooler service"])).into(), rng.range(30, 250) * 100, "Cash", "Local contractor", String::new()));
            }
            exps.push((ci, date_in(&mut rng, p, 1, 10), "Cleaning", "Cleaning supplies".into(), rng.range(60, 120) * 100, "Cash", "General store", String::new()));
            exps.push((ci, date_in(&mut rng, p, 1, 28), "Water", "Water tanker".into(), 3500, "Cash", "Water supplier", String::new()));
            if ci == 1 {
                exps.push((ci, format!("{p}-05"), "Rent", "Building rent".into(), 180_000, "Cheque", "Building owner (sample)", format!("Cheque {:06}", 400100 + mi)));
            }
        }
        exps.push((ci, "2026-08-13".into(), "Events", "Independence Day function".into(), scale(35_000), "Cash", "Decor and sweets", String::new()));
        exps.push((ci, "2026-08-02".into(), "Furniture & Equipment", "New student desks".into(), scale(220_000), "Bank transfer", "Furniture maker (sample)", "INV-778".into()));
        exps.push((ci, "2026-09-25".into(), "Taxes & Fees", "Property tax".into(), 18_000, "Bank transfer", "Excise and Taxation", String::new()));
        exps.push((ci, "2026-11-09".into(), "Events", "Iqbal Day programme".into(), 12_000, "Cash", "Decor", String::new()));
    }
    exps.retain(|e| e.1.as_str() <= LAST_DAY);
    exps.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    {
        let ws = wb.add_worksheet().set_name("Expenses").unwrap();
        header(ws, &["Campus", "Date", "Category", "Details", "Amount", "Paid by", "Paid to", "Reference"], &bold);
        for (i, e) in exps.iter().enumerate() {
            let r = i as u32 + 1;
            ws.write_string(r, 0, CAMPUSES[e.0].0).unwrap();
            ws.write_string(r, 1, &e.1).unwrap();
            ws.write_string(r, 2, e.2).unwrap();
            ws.write_string(r, 3, &e.3).unwrap();
            ws.write_number(r, 4, e.4 as f64).unwrap();
            ws.write_string(r, 5, e.5).unwrap();
            ws.write_string(r, 6, e.6).unwrap();
            if !e.7.is_empty() {
                ws.write_string(r, 7, &e.7).unwrap();
            }
        }
        ws.set_freeze_panes(1, 0).unwrap();
        ws.autofit();
    }

    // ---------------- Read me ----------------
    {
        let ws = wb.add_worksheet().set_name("Read me").unwrap();
        let lines = [
            "SmartSchoolFees-Setup.xlsx (dummy test data, every name and number is made up)",
            "",
            "Upload this file to the school's Google Drive (any folder). Keep the file name exactly as it is.",
            "Then open The Smart School Fees and choose Sign in with Google. The app finds this file and loads it.",
            "",
            "Sheets: School, Campuses, Bank accounts, Fee types, Classes, Class fees, Students, Staff, Payments, Expenses.",
            "Amounts are in rupees. Empty cells are fine. Columns in Students named after a fee type (Tuition Fee, Transport Fee)",
            "are that student's own monthly fee. Leave them empty to use the class fee.",
            "Fees Start Month: the first month the student is billed, for example 2026-02.",
            "Previous Dues: money still owed from the old system; it is added to the student's first fee voucher.",
            "School sheet, Make fee vouchers from / up to: monthly vouchers are made for these months when the file is loaded.",
            "Payments: money received before the switch. Amount is the money received, including any late fine.",
            "  Each payment is applied to the student's oldest unpaid fee, the same way the app does it.",
            "  Cancelled = Yes keeps the receipt but marks it cancelled, with the reason.",
            "Staff: accounts for other people. An empty password creates the account switched off.",
        ];
        for (i, l) in lines.iter().enumerate() {
            ws.write_string(i as u32, 0, *l).unwrap();
        }
        ws.set_column_width(0, 120).unwrap();
    }
    wb.save(&path).unwrap();
    std::fs::write(folder.join("expected.csv"), expected).unwrap();
    let mut totals = String::from("campus,payments,cancelled,collected,fines,discounts,bank_payments,expenses,expense_total
");
    for (ci, c) in CAMPUSES.iter().enumerate() {
        let mine: Vec<&Pay> = pays.iter().filter(|p| p.campus == ci).collect();
        let live = || mine.iter().filter(|p| !p.cancelled);
        let ex: Vec<_> = exps.iter().filter(|e| e.0 == ci).collect();
        let _ = writeln!(
            totals,
            "{},{},{},{},{},{},{},{},{}",
            c.1,
            mine.len(),
            mine.len() - live().count(),
            live().map(|p| p.amount).sum::<i64>(),
            live().map(|p| p.fine).sum::<i64>(),
            mine.iter().map(|p| p.discount).sum::<i64>(),
            live().filter(|p| !p.bank.is_empty()).count(),
            ex.len(),
            ex.iter().map(|e| e.4).sum::<i64>()
        );
    }
    std::fs::write(folder.join("expected-totals.csv"), totals).unwrap();
    println!("{}", path.display());
    println!("{} students, {} payments ({} cancelled), {} expenses", students.len(), pays.len(), pays.iter().filter(|p| p.cancelled).count(), exps.len());
    for (k, n) in kinds {
        println!("  {k}: {n}");
    }
}
