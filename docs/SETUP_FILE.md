# The setup file: SmartSchoolFees-Setup.xlsx

The whole school (campuses, bank accounts, fee types, classes, class fees and every student) can be
loaded from one Excel file. Name it exactly **SmartSchoolFees-Setup.xlsx** and upload it to the
school's records repository on GitHub, in any folder (Add file, Upload files). When the app is
opened for the first time it connects to the repository, finds the file by its name, shows what is in
it, and loads it.

The file can also be chosen from the computer ("No internet right now? Use a setup file from this
computer" on the welcome screen).

A complete example is in `test-data/SmartSchoolFees-Setup.xlsx`: 3,000 made-up students, fee
vouchers from August to November 2026 and the payments made against them, in every state the app has
to handle (paid on time, paid late with a fine, part paid, behind, never paid, paid in advance,
discounts, cancelled receipts, bank transfers), plus expenses and staff accounts.

## Rules for every sheet

- The first row holds the column names. Names are matched without caring about capitals or spaces.
- Empty rows are ignored. Empty cells are fine unless a column is marked required.
- Amounts are in rupees: `4500`, `4,500` and `Rs. 4500` all work.
- Dates: `2026-02-15`, `15/02/2026` or an Excel date. Months: `2026-02`, `Feb 2026` or `February 2026`.
- If there is only one campus, the Campus column may be left empty everywhere.

## Sheets

### School
Two columns, **Setting** and **Value**.

| Setting | Example |
|---|---|
| School name | The Smart School |
| Currency | Rs. |
| Session starts in | August |
| Academic session | 2026-27 |
| Fee due day | 10 |
| Late fine type | No fine, Fixed or Per day |
| Late fine amount | 300 |
| Highest late fine | 1000 |
| WhatsApp country code | 92 |
| Make fee vouchers from | August 2026 (optional: monthly vouchers are made for these months when the file loads) |
| Make fee vouchers up to | November 2026 (optional, empty = the current month) |

### Campuses (required)
Campus (required), Code (3 letters, starts receipt numbers, e.g. JAM), Address, Phone, Email.

### Bank accounts
Campus, Bank name (required), Account title, Account number (required), IBAN, Branch.
They are printed on every fee voucher of that campus.

### Fee types (required)
Campus (empty means every campus), Fee type (required), Charged (`Monthly` or `One time`),
Months (empty means every month, or a list such as `August` or `December, May`).

### Classes
Campus, Class (required), Sections (`A,B,C`), Order (1 for the youngest class).

### Class fees
Campus, Class, then **one column per fee type**, named exactly like the fee type (for example
`Tuition Fee`, `Admission Fee`). These are the amounts for **new admissions**.

### Students
| Column | Notes |
|---|---|
| Campus | |
| Admission No | Must be different for every student of a campus. Empty = numbered automatically. |
| Student Name | Required |
| Father/Guardian Name, Mother Name, Gender, Date of Birth | |
| Class | Required. A class not in the Classes sheet is added. |
| Section, Roll No, Phone, Phone 2, Email, Address | Phone is used for WhatsApp reminders. |
| Admission Date | |
| Fees Start Month | First month the student is charged. Empty = the admission month. |
| Family Code | Same code for brothers and sisters. |
| Status | Studying (default), Left or Passed out. |
| Previous Dues | Money still owed from the old system. Added to the student's next fee voucher. |
| Concession %, Concession Reason | Taken off the tuition fee every month. |
| Notes | |
| Tuition Fee, Transport Fee, ... | Optional. A column named after a monthly fee type is **this student's own monthly fee**. Empty = the class fee. Use this for students admitted in earlier years at a lower fee. |

### Staff (optional)
Full name, Username (required), Role (`Administrator`, `Accountant` or `View only`), Campus (empty =
all campuses), Temporary password (at least 6 characters; empty = the account is created switched off
until an administrator sets a password). Staff should change the temporary password after signing in.

### Payments (optional, money received before the switch)
| Column | Notes |
|---|---|
| Campus, Admission No | Required. The student must be in the Students sheet. |
| Date | Required, not in the future. |
| Amount | The money received, including any late fine. |
| Paid by | Cash, Bank transfer, Easypaisa, JazzCash, Cheque, Card. |
| Bank account number | For bank transfers: the school account the money went into. |
| Reference | Transaction or cheque number. |
| Received by | Username or full name from the Staff sheet. Empty = the administrator. |
| Late fine | Fine included in the amount. It is added to the oldest unpaid voucher. |
| Discount, Discount reason | Taken off the oldest unpaid voucher. |
| Note | |
| Cancelled, Cancel reason | `Yes` keeps the receipt but marks it cancelled. |

Payments are applied in date order to each student's oldest unpaid fee, exactly as when fees are
collected in the app, so vouchers show as paid, part paid or unpaid on their own.

### Expenses (optional)
Campus, Date, Category, Details, Amount, Paid by, Paid to, Reference.

## What happens when it loads

- Everything is checked first. Rows with problems are listed and skipped; the rest is loaded.
- Each student's own monthly fee is saved. Later changes to class fees only affect new admissions.
- If the School sheet asks for it, monthly fee vouchers are made, then the payments are applied.
- The administrator account is created on the same screen.
- The records are then saved online automatically.
