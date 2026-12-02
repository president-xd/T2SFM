// Reports for the open campus. Every tab can be printed or saved to Excel.
import { useEffect, useState, type ReactNode } from "react";
import { FileSpreadsheet, Printer, Receipt, Scale, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import {
  api,
  type ClassOutstanding,
  type HeadSummary,
  type MonthPoint,
  type MonthSummary,
  type NamedTotal,
  type PaymentRow,
} from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import {
  currentPeriod,
  firstOfMonth,
  fmtDate,
  lastOfMonth,
  major,
  methodLabel,
  money,
  MONTH_NAMES,
  PAYMENT_METHODS,
  periodLong,
  today,
} from "../lib/format";
import { useReportTools } from "../lib/tools";
import {
  Button,
  Card,
  cn,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  Input,
  LoadingBlock,
  Notice,
  PageHeader,
  Select,
  StatCard,
  Tabs,
  Toolbar,
  type Column,
} from "../components/ui";
import { ChargedCollectedChart, plural } from "./Dashboard";

type TabId = "collection" | "monthly" | "classes" | "heads" | "income";

const TABS: { id: TabId; label: string }[] = [
  { id: "collection", label: "Collection" },
  { id: "monthly", label: "Monthly summary" },
  { id: "classes", label: "Class summary" },
  { id: "heads", label: "Fee types" },
  { id: "income", label: "Income and expenses" },
];

const isTab = (t: string | undefined): t is TabId => TABS.some((x) => x.id === t);

const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);
const count = (n: number) => n.toLocaleString("en-US");
const entries = (n: number) => `${count(n)} ${n === 1 ? "entry" : "entries"}`;

/** The school year (as the calendar year it starts in) that today falls in. */
function schoolYearOf(startMonth: number): number {
  const now = new Date();
  return now.getMonth() + 1 >= startMonth ? now.getFullYear() : now.getFullYear() - 1;
}

/** First month of the current school year (August start), e.g. "2026-08". */
function schoolYearStartPeriod(): string {
  return `${schoolYearOf(8)}-08`;
}

function ExportButtons({ onPrint, onExcel, disabled }: { onPrint: () => void; onExcel: () => void; disabled?: boolean }) {
  return (
    <div className="ml-auto flex items-center gap-2">
      <Button icon={Printer} onClick={onPrint} disabled={disabled}>
        Print
      </Button>
      <Button icon={FileSpreadsheet} onClick={onExcel} disabled={disabled}>
        Excel
      </Button>
    </div>
  );
}

/** Shows loading, an error, or the report body, keeping the old figures visible (faded) while refreshing. */
function ReportBody<T>({ data, error, loading, children }: { data: T | null; error: string | null; loading: boolean; children: (d: T) => ReactNode }) {
  if (error && !data) return <Notice tone="error" title="This report could not be loaded">{error}</Notice>;
  if (!data) return <LoadingBlock />;
  return (
    <div className={cn("space-y-5 transition-opacity", loading && "opacity-70")}>
      {error && <Notice tone="error">{error}</Notice>}
      {children(data)}
    </div>
  );
}

function DateField({ label, value, onChange, type = "date" }: { label: string; value: string; onChange: (v: string) => void; type?: "date" | "month" }) {
  return (
    <Field label={label} className="w-40">
      <Input type={type} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

// ---------------------------------------------------------------- 1. collection

function NamedTotalsCard({ title, nameHeader, rows, label }: { title: string; nameHeader: string; rows: NamedTotal[]; label?: (name: string) => string }) {
  const columns: Column<NamedTotal>[] = [
    { key: "name", header: nameHeader, cell: (r) => (label ? label(r.name) : r.name), sortValue: (r) => r.name },
    { key: "count", header: "Receipts", align: "right", cell: (r) => count(r.count), sortValue: (r) => r.count },
    { key: "amount", header: "Amount", align: "right", cell: (r) => money(r.amount), sortValue: (r) => r.amount },
  ];
  return (
    <Card title={title} padded={false}>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.name}
        maxHeight="280px"
        empty={<p className="px-4 py-8 text-center text-sm text-ink-500">Nothing collected in this period.</p>}
      />
    </Card>
  );
}

function CollectionTab() {
  const { printReport, exportExcel } = useReportTools();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(lastOfMonth());
  const [method, setMethod] = useState("");
  const [userId, setUserId] = useState("");
  const [classId, setClassId] = useState("");
  const users = useLoad(() => api.listUserNames(), []);
  const classes = useLoad(() => api.listClasses(), []);
  const report = useLoad(() => api.reportCollection({ from, to, method, userId, classId }), [from, to, method, userId, classId]);

  const userName = users.data?.find((u) => u.id === userId)?.fullName;
  const className = classes.data?.find((c) => c.id === classId)?.name;
  const subtitle = [
    `${from ? fmtDate(from) : "Start"} to ${to ? fmtDate(to) : "today"}`,
    method && methodLabel(method),
    userName && `received by ${userName}`,
    className,
  ]
    .filter(Boolean)
    .join(", ");

  const classOf = (r: PaymentRow) => (r.className ? `${r.className}${r.section ? ` ${r.section}` : ""}` : "");

  const columns: Column<PaymentRow>[] = [
    { key: "receipt", header: "Receipt no.", cell: (r) => r.receiptNo, sortValue: (r) => r.receiptNo },
    { key: "date", header: "Date", cell: (r) => fmtDate(r.date), sortValue: (r) => r.date },
    {
      key: "student",
      header: "Student",
      sortValue: (r) => r.studentName,
      cell: (r) => (
        <span>
          <span className="font-medium text-ink-800">{r.studentName}</span>
          {r.admissionNo && <span className="ml-1.5 text-xs text-ink-400">{r.admissionNo}</span>}
        </span>
      ),
    },
    { key: "class", header: "Class", cell: classOf, sortValue: classOf },
    { key: "method", header: "Method", cell: (r) => methodLabel(r.method), sortValue: (r) => methodLabel(r.method) },
    { key: "by", header: "Received by", cell: (r) => r.receivedByName, sortValue: (r) => r.receivedByName },
    { key: "amount", header: "Amount", align: "right", cell: (r) => money(r.amount), sortValue: (r) => r.amount },
  ];

  const print = () => {
    const d = report.data;
    if (!d) return;
    printReport({
      title: "Fee collection",
      subtitle,
      landscape: true,
      summary: [["Total collected", money(d.total)], ["Receipts", count(d.count)], ...d.byMethod.map((m): [string, ReactNode] => [methodLabel(m.name), money(m.amount)])],
      columns: [
        { header: "Receipt no." },
        { header: "Date" },
        { header: "Student" },
        { header: "Class" },
        { header: "Method" },
        { header: "Received by" },
        { header: "Amount", align: "right" },
      ],
      rows: d.rows.map((r) => [r.receiptNo, fmtDate(r.date), r.studentName, classOf(r), methodLabel(r.method), r.receivedByName, money(r.amount)]),
      totals: [`Total, ${plural(d.count, "receipt")}`, "", "", "", "", "", money(d.total)],
    });
  };

  const excel = () => {
    const d = report.data;
    if (!d) return;
    void exportExcel({
      fileName: "Fee collection",
      title: "Fee collection",
      subtitle,
      columns: ["Receipt no.", "Date", "Student", "Admission no.", "Class", "Method", "Received by", "Amount"],
      rows: [
        ...d.rows.map((r) => [r.receiptNo, fmtDate(r.date), r.studentName, r.admissionNo, classOf(r), methodLabel(r.method), r.receivedByName, major(r.amount)]),
        ["Total", "", "", "", "", "", "", major(d.total)],
      ],
    });
  };

  return (
    <>
      <Toolbar>
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
        <Field label="Method" className="w-44">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">All methods</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Received by" className="w-48">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {(users.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Class" className="w-44">
          <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">All classes</option>
            {(classes.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <ExportButtons onPrint={print} onExcel={excel} disabled={!report.data?.rows.length} />
      </Toolbar>

      <ReportBody {...report}>
        {(d) => (
          <>
            <div className="grid grid-cols-2 gap-4">
              <StatCard label="Total collected" value={money(d.total)} hint={subtitle} icon={Wallet} tone="brand" />
              <StatCard label="Receipts" value={count(d.count)} hint={d.count ? `Average ${money(Math.round(d.total / d.count))} each` : "No receipts in this period"} icon={Receipt} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <NamedTotalsCard title="By payment method" nameHeader="Method" rows={d.byMethod} label={methodLabel} />
              <NamedTotalsCard title="By person" nameHeader="Received by" rows={d.byUser} />
              <NamedTotalsCard title="By class" nameHeader="Class" rows={d.byClass} />
              <NamedTotalsCard title="By day" nameHeader="Date" rows={[...d.byDay].reverse()} label={fmtDate} />
            </div>
            <Card title="All receipts" subtitle={plural(d.count, "receipt")} padded={false}>
              <DataTable
                columns={columns}
                rows={d.rows}
                rowKey={(r) => r.id}
                maxHeight="560px"
                empty={<EmptyState icon={Receipt} title="No fees collected" text="Nothing was collected for these choices. Try a different date range." />}
                footer={
                  <>
                    <FootCell colSpan={6}>Total, {plural(d.count, "receipt")}</FootCell>
                    <FootCell align="right">{money(d.total)}</FootCell>
                  </>
                }
              />
            </Card>
          </>
        )}
      </ReportBody>
    </>
  );
}

// ---------------------------------------------------------------- 2. monthly summary

function MonthlyTab() {
  const { printReport, exportExcel } = useReportTools();
  const [startMonth, setStartMonth] = useState(8);
  const [year, setYear] = useState(() => schoolYearOf(8));
  const report = useLoad(() => api.reportMonthly(year, startMonth), [year, startMonth]);
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 7 }, (_, i) => thisYear + 1 - i);
  const short = (m: number) => MONTH_NAMES[(m - 1 + 12) % 12]!.slice(0, 3);
  const yearLabel = (y: number) => (startMonth === 1 ? String(y) : `${short(startMonth)} ${y} to ${short(startMonth - 1)} ${y + 1}`);
  const subtitle = yearLabel(year);

  const columns: Column<MonthSummary>[] = [
    { key: "month", header: "Month", cell: (r) => periodLong(r.period) },
    { key: "vouchers", header: "Vouchers", align: "right", cell: (r) => count(r.vouchers) },
    { key: "gross", header: "Fees charged", align: "right", cell: (r) => money(r.gross) },
    { key: "concessions", header: "Concessions", align: "right", cell: (r) => money(-r.concessions) },
    { key: "fines", header: "Late fines", align: "right", cell: (r) => money(r.fines) },
    { key: "billed", header: "Total charged", align: "right", cell: (r) => <span className="font-medium text-ink-900">{money(r.billed)}</span> },
    { key: "collected", header: "Collected", align: "right", cell: (r) => money(r.collected) },
    { key: "expenses", header: "Expenses", align: "right", cell: (r) => money(r.expenses) },
  ];

  const totalsOf = (d: MonthSummary[]) => ({
    vouchers: sum(d, (r) => r.vouchers),
    gross: sum(d, (r) => r.gross),
    concessions: sum(d, (r) => r.concessions),
    fines: sum(d, (r) => r.fines),
    billed: sum(d, (r) => r.billed),
    collected: sum(d, (r) => r.collected),
    expenses: sum(d, (r) => r.expenses),
  });

  const print = () => {
    const d = report.data;
    if (!d) return;
    const t = totalsOf(d);
    printReport({
      title: "Monthly summary",
      subtitle,
      landscape: true,
      summary: [["Total charged", money(t.billed)], ["Collected", money(t.collected)], ["Expenses", money(t.expenses)]],
      columns: [
        { header: "Month" },
        { header: "Vouchers", align: "right" },
        { header: "Fees charged", align: "right" },
        { header: "Concessions", align: "right" },
        { header: "Late fines", align: "right" },
        { header: "Total charged", align: "right" },
        { header: "Collected", align: "right" },
        { header: "Expenses", align: "right" },
      ],
      rows: d.map((r) => [periodLong(r.period), count(r.vouchers), money(r.gross), money(-r.concessions), money(r.fines), money(r.billed), money(r.collected), money(r.expenses)]),
      totals: ["Total", count(t.vouchers), money(t.gross), money(-t.concessions), money(t.fines), money(t.billed), money(t.collected), money(t.expenses)],
    });
  };

  const excel = () => {
    const d = report.data;
    if (!d) return;
    const t = totalsOf(d);
    void exportExcel({
      fileName: "Monthly summary",
      title: "Monthly summary",
      subtitle,
      columns: ["Month", "Vouchers", "Fees charged", "Concessions", "Late fines", "Total charged", "Collected", "Expenses"],
      rows: [
        ...d.map((r) => [periodLong(r.period), r.vouchers, major(r.gross), major(-r.concessions), major(r.fines), major(r.billed), major(r.collected), major(r.expenses)]),
        ["Total", t.vouchers, major(t.gross), major(-t.concessions), major(t.fines), major(t.billed), major(t.collected), major(t.expenses)],
      ],
    });
  };

  return (
    <>
      <Toolbar>
        <Field label="Year starts in" className="w-44">
          <Select value={startMonth} onChange={(e) => setStartMonth(Number(e.target.value))}>
            {MONTH_NAMES.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Year" className="w-60">
          <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {yearLabel(y)}
              </option>
            ))}
          </Select>
        </Field>
        <ExportButtons onPrint={print} onExcel={excel} disabled={!report.data} />
      </Toolbar>

      <ReportBody {...report}>
        {(d) => {
          const t = totalsOf(d);
          return (
            <>
              <Card title="Charged and collected" subtitle={subtitle}>
                <ChargedCollectedChart months={d} height={240} />
              </Card>
              <Card title="Month by month" padded={false}>
                <DataTable
                  columns={columns}
                  rows={d}
                  rowKey={(r) => r.period}
                  footer={
                    <>
                      <FootCell>Total</FootCell>
                      <FootCell align="right">{count(t.vouchers)}</FootCell>
                      <FootCell align="right">{money(t.gross)}</FootCell>
                      <FootCell align="right">{money(-t.concessions)}</FootCell>
                      <FootCell align="right">{money(t.fines)}</FootCell>
                      <FootCell align="right">{money(t.billed)}</FootCell>
                      <FootCell align="right">{money(t.collected)}</FootCell>
                      <FootCell align="right">{money(t.expenses)}</FootCell>
                    </>
                  }
                />
              </Card>
            </>
          );
        }}
      </ReportBody>
    </>
  );
}

// ---------------------------------------------------------------- 3. class summary

function ClassesTab() {
  const { printReport, exportExcel } = useReportTools();
  const report = useLoad(() => api.reportClasses(), []);
  const subtitle = `As of ${fmtDate(today())}`;

  const columns: Column<ClassOutstanding>[] = [
    { key: "class", header: "Class", cell: (r) => <span className="font-medium text-ink-800">{r.className}</span> },
    { key: "students", header: "Students", align: "right", cell: (r) => count(r.students), sortValue: (r) => r.students },
    { key: "billed", header: "Charged", align: "right", cell: (r) => money(r.billed), sortValue: (r) => r.billed },
    { key: "paid", header: "Paid", align: "right", cell: (r) => money(r.paid), sortValue: (r) => r.paid },
    {
      key: "due",
      header: "Still due",
      align: "right",
      sortValue: (r) => r.outstanding,
      cell: (r) => <span className={r.outstanding > 0 ? "font-medium text-ink-900" : "text-ink-400"}>{money(r.outstanding)}</span>,
    },
    { key: "defaulters", header: "Defaulters", align: "right", cell: (r) => count(r.defaulters), sortValue: (r) => r.defaulters },
  ];

  const totalsOf = (d: ClassOutstanding[]) => ({
    students: sum(d, (r) => r.students),
    billed: sum(d, (r) => r.billed),
    paid: sum(d, (r) => r.paid),
    outstanding: sum(d, (r) => r.outstanding),
    defaulters: sum(d, (r) => r.defaulters),
  });

  const print = () => {
    const d = report.data;
    if (!d) return;
    const t = totalsOf(d);
    printReport({
      title: "Class summary",
      subtitle,
      summary: [["Students", count(t.students)], ["Still due", money(t.outstanding)], ["Defaulters", count(t.defaulters)]],
      columns: [
        { header: "Class" },
        { header: "Students", align: "right" },
        { header: "Charged", align: "right" },
        { header: "Paid", align: "right" },
        { header: "Still due", align: "right" },
        { header: "Defaulters", align: "right" },
      ],
      rows: d.map((r) => [r.className, count(r.students), money(r.billed), money(r.paid), money(r.outstanding), count(r.defaulters)]),
      totals: ["Total", count(t.students), money(t.billed), money(t.paid), money(t.outstanding), count(t.defaulters)],
    });
  };

  const excel = () => {
    const d = report.data;
    if (!d) return;
    const t = totalsOf(d);
    void exportExcel({
      fileName: "Class summary",
      title: "Class summary",
      subtitle,
      columns: ["Class", "Students", "Charged", "Paid", "Still due", "Defaulters"],
      rows: [
        ...d.map((r) => [r.className, r.students, major(r.billed), major(r.paid), major(r.outstanding), r.defaulters]),
        ["Total", t.students, major(t.billed), major(t.paid), major(t.outstanding), t.defaulters],
      ],
    });
  };

  return (
    <>
      <Toolbar>
        <p className="self-center text-sm text-ink-500">All fees charged and paid so far for each class, and what is still due today.</p>
        <ExportButtons onPrint={print} onExcel={excel} disabled={!report.data?.length} />
      </Toolbar>
      <ReportBody {...report}>
        {(d) => {
          const t = totalsOf(d);
          return (
            <Card padded={false}>
              <DataTable
                columns={columns}
                rows={d}
                rowKey={(r) => r.classId || r.className}
                empty={<EmptyState title="No classes yet" text="Add classes and students to see this report." />}
                footer={
                  <>
                    <FootCell>Total</FootCell>
                    <FootCell align="right">{count(t.students)}</FootCell>
                    <FootCell align="right">{money(t.billed)}</FootCell>
                    <FootCell align="right">{money(t.paid)}</FootCell>
                    <FootCell align="right">{money(t.outstanding)}</FootCell>
                    <FootCell align="right">{count(t.defaulters)}</FootCell>
                  </>
                }
              />
            </Card>
          );
        }}
      </ReportBody>
    </>
  );
}

// ---------------------------------------------------------------- 4. fee types

function HeadsTab() {
  const { printReport, exportExcel } = useReportTools();
  const [fromPeriod, setFromPeriod] = useState(schoolYearStartPeriod);
  const [toPeriod, setToPeriod] = useState(currentPeriod());
  const report = useLoad(() => api.reportFeeHeads(fromPeriod, toPeriod), [fromPeriod, toPeriod]);
  const subtitle = `${fromPeriod ? periodLong(fromPeriod) : "Start"} to ${toPeriod ? periodLong(toPeriod) : "now"}`;
  // Concessions reduce what is charged, so they are always shown as minus amounts.
  const amountOf = (r: HeadSummary) => (r.kind === "discount" ? -Math.abs(r.amount) : r.amount);

  const columns: Column<HeadSummary>[] = [
    { key: "name", header: "Fee type", cell: (r) => <span className="font-medium text-ink-800">{r.name}</span> },
    { key: "lines", header: "Entries", align: "right", cell: (r) => count(r.lines), sortValue: (r) => r.lines },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      sortValue: amountOf,
      cell: (r) => <span className={amountOf(r) < 0 ? "text-brand-700" : undefined}>{money(amountOf(r))}</span>,
    },
  ];

  const print = () => {
    const d = report.data;
    if (!d) return;
    printReport({
      title: "Fee types",
      subtitle,
      columns: [{ header: "Fee type" }, { header: "Entries", align: "right" }, { header: "Amount", align: "right" }],
      rows: d.map((r) => [r.name, count(r.lines), money(amountOf(r))]),
      totals: ["Total charged", count(sum(d, (r) => r.lines)), money(sum(d, amountOf))],
    });
  };

  const excel = () => {
    const d = report.data;
    if (!d) return;
    void exportExcel({
      fileName: "Fee types",
      title: "Fee types",
      subtitle,
      columns: ["Fee type", "Entries", "Amount"],
      rows: [...d.map((r) => [r.name, r.lines, major(amountOf(r))]), ["Total charged", sum(d, (r) => r.lines), major(sum(d, amountOf))]],
    });
  };

  return (
    <>
      <Toolbar>
        <DateField label="From month" type="month" value={fromPeriod} onChange={setFromPeriod} />
        <DateField label="To month" type="month" value={toPeriod} onChange={setToPeriod} />
        <ExportButtons onPrint={print} onExcel={excel} disabled={!report.data?.length} />
      </Toolbar>
      <ReportBody {...report}>
        {(d) => (
          <Card title="Charged on fee vouchers by fee type" subtitle={subtitle} padded={false} className="max-w-3xl">
            <DataTable
              columns={columns}
              rows={d}
              rowKey={(r) => `${r.kind}:${r.name}`}
              empty={<EmptyState title="No fees charged" text="No fee vouchers were made for these months." />}
              footer={
                <>
                  <FootCell>Total charged</FootCell>
                  <FootCell align="right">{count(sum(d, (r) => r.lines))}</FootCell>
                  <FootCell align="right">{money(sum(d, amountOf))}</FootCell>
                </>
              }
            />
          </Card>
        )}
      </ReportBody>
    </>
  );
}

// ---------------------------------------------------------------- 5. income and expenses

function IncomeTab() {
  const { printReport, exportExcel } = useReportTools();
  const [from, setFrom] = useState(() => `${schoolYearStartPeriod()}-01`);
  const [to, setTo] = useState(today());
  const report = useLoad(() => api.reportIncomeExpense(from, to), [from, to]);
  const subtitle = `${fmtDate(from)} to ${fmtDate(to)}`;

  const monthColumns: Column<MonthPoint>[] = [
    { key: "month", header: "Month", cell: (r) => periodLong(r.period) },
    { key: "collected", header: "Collected", align: "right", cell: (r) => money(r.collected) },
    { key: "expenses", header: "Expenses", align: "right", cell: (r) => money(r.expenses) },
    {
      key: "diff",
      header: "Difference",
      align: "right",
      cell: (r) => {
        const diff = r.collected - r.expenses;
        return <span className={cn("font-medium", diff < 0 ? "text-brand-700" : "text-ink-900")}>{money(diff)}</span>;
      },
    },
  ];

  const categoryColumns = (total: number): Column<NamedTotal>[] => [
    { key: "name", header: "Category", cell: (r) => r.name, sortValue: (r) => r.name },
    { key: "count", header: "Entries", align: "right", cell: (r) => count(r.count), sortValue: (r) => r.count },
    { key: "amount", header: "Amount", align: "right", cell: (r) => money(r.amount), sortValue: (r) => r.amount },
    { key: "share", header: "Share", align: "right", cell: (r) => (total > 0 ? `${Math.round((r.amount / total) * 100)}%` : "") },
  ];

  const print = () => {
    const d = report.data;
    if (!d) return;
    printReport({
      title: "Income and expenses",
      subtitle,
      summary: [
        ["Income (fees collected)", money(d.income)],
        ["Expenses", money(d.expense)],
        ["Balance", money(d.income - d.expense)],
        ...d.byCategory.map((c): [string, ReactNode] => [c.name, money(c.amount)]),
      ],
      columns: [{ header: "Month" }, { header: "Collected", align: "right" }, { header: "Expenses", align: "right" }, { header: "Difference", align: "right" }],
      rows: d.months.map((r) => [periodLong(r.period), money(r.collected), money(r.expenses), money(r.collected - r.expenses)]),
      totals: ["Total", money(d.income), money(d.expense), money(d.income - d.expense)],
    });
  };

  const excel = () => {
    const d = report.data;
    if (!d) return;
    void exportExcel({
      fileName: "Income and expenses",
      title: "Income and expenses",
      subtitle,
      columns: ["Month", "Collected", "Expenses", "Difference"],
      rows: [
        ...d.months.map((r) => [periodLong(r.period), major(r.collected), major(r.expenses), major(r.collected - r.expenses)]),
        ["Total", major(d.income), major(d.expense), major(d.income - d.expense)],
        [null, null, null, null],
        ["Expenses by category", null, null, null],
        ...d.byCategory.map((c) => [c.name, null, major(c.amount), null]),
      ],
    });
  };

  return (
    <>
      <Toolbar>
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
        <ExportButtons onPrint={print} onExcel={excel} disabled={!report.data} />
      </Toolbar>
      <ReportBody {...report}>
        {(d) => {
          const balance = d.income - d.expense;
          return (
            <>
              <div className="grid grid-cols-3 gap-4">
                <StatCard label="Income" value={money(d.income)} hint="Fees collected" icon={TrendingUp} tone="green" />
                <StatCard label="Expenses" value={money(d.expense)} hint={entries(sum(d.byCategory, (c) => c.count))} icon={TrendingDown} tone="amber" />
                <StatCard
                  label="Balance"
                  value={money(balance)}
                  hint={balance >= 0 ? "More came in than was spent" : "More was spent than came in"}
                  icon={Scale}
                  tone={balance >= 0 ? "green" : "brand"}
                />
              </div>
              <div className="grid gap-5 lg:grid-cols-5">
                <Card title="Month by month" padded={false} className="lg:col-span-3">
                  <DataTable
                    columns={monthColumns}
                    rows={d.months}
                    rowKey={(r) => r.period}
                    empty={<EmptyState title="No months in this range" />}
                    footer={
                      <>
                        <FootCell>Total</FootCell>
                        <FootCell align="right">{money(d.income)}</FootCell>
                        <FootCell align="right">{money(d.expense)}</FootCell>
                        <FootCell align="right">{money(balance)}</FootCell>
                      </>
                    }
                  />
                </Card>
                <Card title="Expenses by category" padded={false} className="lg:col-span-2">
                  <DataTable
                    columns={categoryColumns(d.expense)}
                    rows={d.byCategory}
                    rowKey={(r) => r.name}
                    empty={<p className="px-4 py-10 text-center text-sm text-ink-500">No expenses in this period.</p>}
                    footer={
                      <>
                        <FootCell>Total</FootCell>
                        <FootCell align="right">{count(sum(d.byCategory, (c) => c.count))}</FootCell>
                        <FootCell align="right">{money(d.expense)}</FootCell>
                        <FootCell />
                      </>
                    }
                  />
                </Card>
              </div>
            </>
          );
        }}
      </ReportBody>
    </>
  );
}

// ---------------------------------------------------------------- page

export function ReportsPage() {
  const { route, campus } = useApp();
  const [tab, setTab] = useState<TabId>(isTab(route.tab) ? route.tab : "collection");
  useEffect(() => {
    if (isTab(route.tab)) setTab(route.tab);
  }, [route.tab]);

  return (
    <>
      <PageHeader title="Reports" subtitle={campus.name ? `Figures for ${campus.name}` : undefined} />
      <Tabs items={TABS} value={tab} onChange={setTab} />
      {tab === "collection" && <CollectionTab />}
      {tab === "monthly" && <MonthlyTab />}
      {tab === "classes" && <ClassesTab />}
      {tab === "heads" && <HeadsTab />}
      {tab === "income" && <IncomeTab />}
    </>
  );
}
