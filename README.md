# The Smart School Fees

Desktop fee management for The Smart School, for Windows 10 and Windows 11 (64-bit and 32-bit).

## What it does

- **Campuses.** Each campus has its own students, classes, fee amounts, vouchers, receipts and
  expenses. Staff can be limited to one campus; administrators switch between campuses from the top
  bar and see all campuses side by side on the dashboard.
- **Starting.** The app connects to the school's online records by itself. It brings in the
  school's records, or loads the whole school from `SmartSchoolFees-Setup.xlsx` in the records
  repository (see [docs/SETUP_FILE.md](docs/SETUP_FILE.md)).
- **Students.** Admission, class and section, family details, concessions (percent or fixed amount),
  brothers and sisters, import from Excel. Each student has a "fees start from" month and their
  **own monthly fee**, fixed when admitted: when a class fee goes up, only new admissions pay more.
- **Year-end promotion.** Everyone moves to the next class by default; only the students who failed
  are marked to stay. The fee increase (one amount for every class, or per class) is added to each
  student's own fee, so Rs 3,000 becomes 3,200 and Rs 4,000 becomes 4,200.
- **Fee vouchers.** For one month or up to 12 months at once, for the whole campus, chosen classes
  or one student, with previous dues, concessions and one-time charges. Every voucher shows the
  campus bank accounts to pay into. Printed three to an A4 page (bank, school and parent copies),
  or **saved as PDF challans** in folders by campus, month and class.
- **Collect fee.** Search a student, see what is due, take full or part payment, late fines and
  discounts, then print a receipt (A4 with two copies, or an 80 mm receipt printer).
- **Bank payments.** When a parent pays into a school account and sends a screenshot, the office
  confirms the payment with the screenshot attached; the voucher becomes paid.
- **Payments, defaulters, expenses and reports.** Daily and date-range collection, monthly summary,
  class summary, fee types, income and expenses. Everything prints and exports to Excel.
  WhatsApp fee reminders for defaulters.
- **Staff accounts and activity history.** Every action records who did it and when.

## Where the records are kept

- **Online** (main copy), in a private GitHub repository opened with an access token. Every
  computer saves there and receives the other computers' changes. Day to day only the changed rows
  are sent, as small change files; a full copy is refreshed every few hours. The token can be
  changed in Settings. See [docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md).
- **On each computer**, in `%APPDATA%\pk.edu.thesmartschools.fees`, so the app works without
  internet.

## Safety and backups

- Every save is a single all-or-nothing step, written to disk before the app says "saved", so a crash
  or power cut cannot leave half a payment behind.
- Money is never stored as a running total. Balances are always worked out from vouchers and
  payments, so they cannot drift.
- **Latest copy** of the records on each computer, refreshed a few minutes after any change and when
  the app closes.
- **Daily copy** each day on each computer (last 30 days kept), so there is always a copy from the
  day before.
- **Online**: the current and previous full copy, plus one copy per day (last 30 days).
- Optional extra copy to a USB or another drive (Settings, Backups).
- If the records file on a computer is ever damaged, the app opens a recovery screen and brings the
  records back from the online records or from a backup instead of crashing.

## Building the installers

Requirements on the build computer: Node.js 20 or newer, Rust (MSVC toolchain), and Visual Studio
Build Tools with the C++ workload.

```powershell
npm install
npm run tauri build                                          # 64-bit installer
npm run tauri build -- --target i686-pc-windows-msvc         # 32-bit installer
```

The installers are written to `src-tauri\target\release\bundle\nsis\` (64-bit) and
`src-tauri\target\i686-pc-windows-msvc\release\bundle\nsis\` (32-bit). Each installer already
contains everything the app needs, including Microsoft Edge WebView2, so nothing is downloaded while
installing.

To build with the access token inside, see [docs/GITHUB_SETUP.md](docs/GITHUB_SETUP.md), step 2.

## For developers

- `src-tauri/src`: Rust backend (SQLite database, online sync through GitHub, backups, reports).
  Run `cargo test` in `src-tauri` for the money and sync tests.
- `src`: React screens. `npm run typecheck` checks them.
- `npm run tauri dev` starts the app in development mode.
- `test-data/`: a made-up school of 3,000 students with four months of payments in every state,
  and an audit that checks every figure the app shows against it (see
  [test-data/README.md](test-data/README.md)).
