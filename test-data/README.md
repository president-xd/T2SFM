# Test data (all made up)

`SmartSchoolFees-Setup.xlsx` loads a complete school for testing. Every name, phone number and
account number in it is invented.

## What is in it

- Two campuses: Jamshoro Campus (JAM) and Second Campus (sample) (SEC), 1,500 students each, 13 classes.
- Three bank accounts (two at Jamshoro, one at the second campus), printed on every voucher.
- Students admitted between 2019 and November 2026. Earlier admissions pay a lower tuition fee
  (Rs 200 less for each year), so one class has students on different fees.
- About 1 in 8 joined during this session (September to November 2026), so their vouchers start later.
- Concessions (10%, 25%, 50%, full scholarship), transport fees, previous dues from the old system,
  students who left or passed out, brothers and sisters with a family code.
- Fee vouchers for August to November 2026, made when the file is loaded.
- About 8,900 payments up to 13 November 2026, in these states:

| State | Students | What it tests |
|---|---|---|
| up to date | about 1,450 | paid every month, some late with a Rs 300 fine |
| missed November | about 370 | one overdue voucher, late fine suggested when collecting |
| part paid | about 350 | part paid vouchers, oldest fee paid first |
| behind | about 300 | never paid or paid only August (defaulters list) |
| advance | about 170 | paid one or two months ahead (credit) |
| paid at once | about 110 | one payment for the whole term, some with a discount |
| discount | about 80 | discount given at the counter with a reason |
| cancelled receipt | about 60 | wrong amount entered, receipt cancelled, entered again |
| paid extra | about 20 | Rs 1,000 more than due, kept as advance |
| no vouchers | 80 | left or passed out |

- Payments by cash, bank transfer (with the school account and a reference), Easypaisa, JazzCash and cheque.
- 106 expenses (salaries, bills, fuel, stationery, rent, events) from August to November.
- Staff accounts (Staff sheet):

| Username | Role | Campus |
|---|---|---|
| acc.jam | Accountant | Jamshoro Campus |
| acc.sec | Accountant | Second Campus (sample) |
| ceo | Administrator | all campuses |
| auditor | View only | all campuses |
| clerk.old | Accountant, switched off | Jamshoro Campus |

  The test password for the active accounts is `Smart@2026`. It is for this dummy file only.

## Other files

- `expected.csv`: what each student should owe after loading (used by the audit test).
- `expected-totals.csv`: receipts, cancelled receipts, money collected, fines, discounts, bank
  payments and expenses per campus.

## Making it again

    cd src-tauri
    cargo run --release --example make_setup_file -- ..\test-data

## Checking every figure

    cd src-tauri
    $env:FMS_STRESS_FILE = "..\test-data\SmartSchoolFees-Setup.xlsx"
    cargo test --release --lib audit -- --ignored --nocapture
