// Fee vouchers: list, print and delete vouchers, make the monthly vouchers and add extra charges.
import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, FileDown, FileSpreadsheet, FilePlus2, FileText, Landmark, PlusCircle, Printer, RotateCcw, Trash2, X } from "lucide-react";
import { api, errorText, type GenerateInput, type GenerateResult, type InvoiceFilter, type InvoiceRow, type StudentRow } from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { useDocPrinters } from "../lib/docs";
import { useReportTools } from "../lib/tools";
import { addMonths, currentPeriod, fmtDate, lastOfMonth, major, money, periodLong, today, toMinor } from "../lib/format";
import { StudentPicker } from "../components/StudentPicker";
import { BankPaymentModal } from "../components/BankPayment";
import { ChallanExportModal, type ChallanScope } from "../components/ChallanExport";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  IconButton,
  Input,
  Modal,
  MoneyInput,
  Notice,
  PageHeader,
  SearchBox,
  Select,
  Toolbar,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";

type StatusFilter = NonNullable<InvoiceFilter["status"]>;

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "", label: "All" },
  { value: "unpaid", label: "Unpaid or part paid" },
  { value: "paid", label: "Paid" },
  { value: "overdue", label: "Overdue" },
];

const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${n === 1 ? word : `${word}s`}`;
const pad = (n: number) => String(n).padStart(2, "0");

/** Printing more vouchers than this at once is slow; saving PDF files is suggested instead. */
const PRINT_WARN = 300;

interface ExportRequest {
  scope?: ChallanScope;
  period?: string;
  months?: number;
  invoiceIds?: string[];
}

/** "November 2026" or "November 2026 to October 2027" */
const monthRange = (period: string, months: number) =>
  months > 1 ? `${periodLong(period)} to ${periodLong(addMonths(period, months - 1))}` : periodLong(period);

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d + days);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/**
 * Due date for a month: the school's due day (never past the month's last day). If that day has
 * already passed when the vouchers are made, parents get a week from today instead.
 */
function dueDateFor(period: string, dueDay: string | undefined): string {
  if (!period) return "";
  const day = Math.max(1, parseInt(dueDay ?? "", 10) || 10);
  const last = Number(lastOfMonth(period).slice(8));
  const usual = `${period}-${pad(Math.min(day, last))}`;
  return usual < today() ? addDays(today(), 7) : usual;
}

function statusOf(r: InvoiceRow): { label: string; tone: "green" | "amber" | "gray" | "red" } {
  if (r.status === "paid") return { label: "Paid", tone: "green" };
  if (r.overdue) return { label: "Overdue", tone: "red" };
  if (r.status === "partial") return { label: "Part paid", tone: "amber" };
  return { label: "Unpaid", tone: "gray" };
}

export function VouchersPage() {
  const { can, go, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { printVouchers } = useDocPrinters();
  const { exportExcel } = useReportTools();

  const [period, setPeriod] = useState(currentPeriod());
  const [classId, setClassId] = useState("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [search, setSearch] = useState("");
  const dSearch = useDebounced(search);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [making, setMaking] = useState(false);
  const [charging, setCharging] = useState(false);
  const [exporting, setExporting] = useState<ExportRequest | null>(null);
  const [paying, setPaying] = useState<InvoiceRow | null>(null);

  const classes = useLoad(() => api.listClasses(), []);
  const list = useLoad(() => api.listInvoices({ period, classId, status, search: dSearch.trim() }), [period, classId, status, dSearch]);
  const rows = list.data ?? [];

  useEffect(() => setSelected(new Set()), [period, classId, status, dSearch]);

  const sum = (f: (r: InvoiceRow) => number) => rows.reduce((t, r) => t + f(r), 0);
  const selectedIds = rows.filter((r) => selected.has(r.id)).map((r) => r.id);
  const className = classes.data?.find((c) => c.id === classId)?.name ?? "";
  const filterText = [
    period ? periodLong(period) : "All months",
    className,
    status ? STATUS_OPTIONS.find((o) => o.value === status)?.label : "",
    dSearch.trim() && `matching "${dSearch.trim()}"`,
  ]
    .filter(Boolean)
    .join(", ");

  const remove = async (r: InvoiceRow) => {
    const ok = await dialogs.confirm({
      title: "Delete this fee voucher?",
      message: (
        <>
          Fee voucher <b>{r.number}</b> for <b>{r.studentName}</b> ({r.periodLabel}, {money(r.total)}) will be deleted. Payments already received
          stay on the student's account. Any extra charges on this voucher will go on the next monthly voucher.
        </>
      ),
      confirmLabel: "Delete voucher",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.deleteInvoice(r.id);
      toast.success(`Fee voucher ${r.number} deleted.`);
      bumpData();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const exportRows = () =>
    exportExcel({
      fileName: "Fee vouchers",
      title: "Fee vouchers",
      subtitle: filterText,
      columns: ["Voucher no.", "Student", "Admission no.", "Father / guardian", "Class", "Section", "Month", "Issue date", "Due date", "Total", "Paid", "Still due", "Status"],
      rows: rows.map((r) => [
        r.number,
        r.studentName,
        r.admissionNo,
        r.fatherName,
        r.className,
        r.section,
        r.periodLabel,
        fmtDate(r.issueDate),
        fmtDate(r.dueDate),
        major(r.total),
        major(r.paid),
        major(r.balance),
        statusOf(r).label,
      ]),
    });

  const columns: Column<InvoiceRow>[] = [
    { key: "number", header: "Voucher no.", sortValue: (r) => r.number, cell: (r) => <span className="font-medium text-ink-900">{r.number}</span> },
    {
      key: "student",
      header: "Student",
      sortValue: (r) => r.studentName.toLowerCase(),
      cell: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-ink-900">{r.studentName}</p>
          <p className="text-xs text-ink-500">Adm. {r.admissionNo}</p>
        </div>
      ),
    },
    { key: "class", header: "Class", sortValue: (r) => `${r.className} ${r.section}`, cell: (r) => [r.className, r.section].filter(Boolean).join(" ") },
    { key: "month", header: "Month", sortValue: (r) => r.period, cell: (r) => r.periodLabel },
    { key: "total", header: "Total", align: "right", sortValue: (r) => r.total, cell: (r) => money(r.total) },
    { key: "paid", header: "Paid", align: "right", sortValue: (r) => r.paid, cell: (r) => money(r.paid) },
    {
      key: "due",
      header: "Still due",
      align: "right",
      sortValue: (r) => r.balance,
      cell: (r) => <span className={cn("font-medium", r.balance > 0 ? "text-ink-900" : "text-ink-400")}>{money(r.balance)}</span>,
    },
    { key: "dueDate", header: "Due date", sortValue: (r) => r.dueDate, cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.dueDate)}</span> },
    {
      key: "status",
      header: "Status",
      sortValue: (r) => statusOf(r).label,
      cell: (r) => {
        const s = statusOf(r);
        return <Badge tone={s.tone}>{s.label}</Badge>;
      },
    },
    {
      key: "actions",
      header: "",
      align: "right",
      width: can("admin") ? "124px" : can("accountant") ? "88px" : "52px",
      cell: (r) => (
        <div className="flex justify-end gap-0.5">
          {can("accountant") && r.status !== "paid" && (
            <IconButton icon={Landmark} label={`Confirm bank payment for voucher ${r.number}`} onClick={() => setPaying(r)} />
          )}
          <IconButton icon={Printer} label={`Print voucher ${r.number}`} onClick={() => void printVouchers([r.id])} />
          {can("admin") && <IconButton icon={Trash2} label={`Delete voucher ${r.number}`} tone="danger" onClick={() => void remove(r)} />}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Fee vouchers"
        subtitle={filterText}
        actions={
          <>
            <Button
              icon={FileDown}
              onClick={() => setExporting({ scope: classId ? { kind: "class", classId } : { kind: "campus" }, period: period || currentPeriod(), months: 1 })}
            >
              Save challans as PDF
            </Button>
            {can("accountant") && (
              <>
                <Button icon={PlusCircle} onClick={() => setCharging(true)}>
                  Add extra charge
                </Button>
                <Button variant="primary" icon={FilePlus2} onClick={() => setMaking(true)}>
                  Make monthly vouchers
                </Button>
              </>
            )}
          </>
        }
      />

      <Toolbar>
        <Field label="Month">
          <div className="flex items-center gap-1">
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} className="w-[170px]" />
            {period ? (
              <IconButton icon={X} label="Show all months" onClick={() => setPeriod("")} />
            ) : (
              <IconButton icon={RotateCcw} label="Show this month" onClick={() => setPeriod(currentPeriod())} />
            )}
          </div>
        </Field>
        <Field label="Class" className="w-[170px]">
          <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">All classes</option>
            {(classes.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status" className="w-[190px]">
          <Select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <SearchBox value={search} onChange={setSearch} placeholder="Student, admission no. or voucher no." className="min-w-[220px] flex-1" />
      </Toolbar>

      <Card
        padded={false}
        title={list.loading && !list.data ? "Fee vouchers" : plural(rows.length, "fee voucher")}
        subtitle={selectedIds.length ? `${selectedIds.length} selected` : undefined}
        actions={
          <>
            {selectedIds.length > 0 && (
              <Button size="sm" icon={Printer} onClick={() => void printVouchers(selectedIds)}>
                Print selected
              </Button>
            )}
            <Button size="sm" icon={Printer} disabled={!rows.length} onClick={() => void printVouchers(rows.map((r) => r.id))}>
              Print all shown
            </Button>
            <Button size="sm" icon={FileSpreadsheet} disabled={!rows.length} onClick={() => void exportRows()}>
              Export to Excel
            </Button>
          </>
        }
      >
        {list.error && (
          <div className="p-4">
            <Notice tone="error">{list.error}</Notice>
          </div>
        )}
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          loading={list.loading && !list.data}
          selected={selected}
          onSelectedChange={setSelected}
          onRowClick={(r) => go("student", { id: r.studentId })}
          maxHeight="max(380px, calc(100vh - 330px))"
          empty={
            <EmptyState
              icon={FileText}
              title="No fee vouchers found"
              text={period && !dSearch && !classId && !status ? `No fee vouchers have been made for ${periodLong(period)} yet.` : "Try a different month, class or status."}
              action={
                can("accountant") && period && !dSearch && !classId && !status ? (
                  <Button variant="primary" icon={FilePlus2} onClick={() => setMaking(true)}>
                    Make this month's vouchers
                  </Button>
                ) : undefined
              }
            />
          }
          footer={
            <>
              <FootCell colSpan={4}>Total of {plural(rows.length, "voucher")}</FootCell>
              <FootCell align="right">{money(sum((r) => r.total))}</FootCell>
              <FootCell align="right">{money(sum((r) => r.paid))}</FootCell>
              <FootCell align="right">{money(sum((r) => r.balance))}</FootCell>
              <FootCell colSpan={3} />
            </>
          }
        />
      </Card>

      {making && (
        <MakeVouchersModal
          onClose={() => setMaking(false)}
          onSavePdf={(req) => {
            setMaking(false);
            setExporting(req);
          }}
        />
      )}
      {charging && <ExtraChargeModal onClose={() => setCharging(false)} />}
      <ChallanExportModal
        open={!!exporting}
        onClose={() => setExporting(null)}
        initialScope={exporting?.scope}
        initialPeriod={exporting?.period}
        initialMonths={exporting?.months}
        invoiceIds={exporting?.invoiceIds}
      />
      <BankPaymentModal open={!!paying} onClose={() => setPaying(null)} studentId={paying?.studentId ?? ""} invoice={paying ?? undefined} />
    </div>
  );
}

// ---------------------------------------------------------------- make monthly vouchers

type Who = "campus" | "classes" | "student";
type MonthsChoice = "1" | "12" | "custom";

function MakeVouchersModal({ onClose, onSavePdf }: { onClose: () => void; onSavePdf: (req: ExportRequest) => void }) {
  const { settings, campus, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { printVouchers } = useDocPrinters();
  const classes = useLoad(() => api.listClasses(), []);
  const allClasses = classes.data ?? [];
  const usualDueDay = Math.min(28, Math.max(1, parseInt(settings.voucher_due_day ?? "", 10) || 10));

  const [who, setWho] = useState<Who>("campus");
  const [student, setStudent] = useState<StudentRow | null>(null);
  const [period, setPeriod] = useState(currentPeriod());
  const [monthsChoice, setMonthsChoice] = useState<MonthsChoice>("1");
  const [customMonths, setCustomMonths] = useState(3);
  const [picked, setPicked] = useState<Set<string> | null>(null); // null = every class ticked
  const [issueDate, setIssueDate] = useState(today());
  const [dueDate, setDueDate] = useState(dueDateFor(currentPeriod(), settings.voucher_due_day));
  const [dueDay, setDueDay] = useState(String(usualDueDay));
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"form" | "preview" | "done">("form");
  const [preview, setPreview] = useState<GenerateResult | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const months = monthsChoice === "1" ? 1 : monthsChoice === "12" ? 12 : customMonths;
  const validPeriod = /^\d{4}-\d{2}$/.test(period);
  const range = validPeriod ? monthRange(period, months) : "";
  const chosen = picked ?? new Set(allClasses.map((c) => c.id));
  const allTicked = allClasses.length > 0 && allClasses.every((c) => chosen.has(c.id));
  const tickedIds = allClasses.filter((c) => chosen.has(c.id)).map((c) => c.id);
  const dueDayNum = parseInt(dueDay, 10);
  const input: GenerateInput = {
    period,
    months,
    classIds: who === "classes" && !allTicked ? tickedIds : [],
    studentIds: who === "student" && student ? [student.id] : [],
    issueDate,
    dueDate,
    dueDay: months > 1 && dueDayNum >= 1 ? dueDayNum : 0,
    note: note.trim(),
    dryRun: true,
  };

  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  const check = async () => {
    setErr(null);
    if (!validPeriod) return setErr("Please choose the first month.");
    if (who === "classes" && tickedIds.length === 0) return setErr("Please tick at least one class.");
    if (who === "student" && !student) return setErr("Please choose the student.");
    if (!issueDate || !dueDate) return setErr("Please choose the issue date and the due date.");
    if (dueDate < issueDate) return setErr("The due date cannot be before the issue date.");
    if (months > 1 && !(dueDayNum >= 1 && dueDayNum <= 28)) return setErr("Please enter a due day from 1 to 28 for the later months.");
    setBusy(true);
    try {
      setPreview(await api.generateVouchers({ ...input, dryRun: true }));
      setStep("preview");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const make = async () => {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.generateVouchers({ ...input, dryRun: false });
      setResult(r);
      setStep("done");
      toast.success(`${plural(r.created, "fee voucher")} made for ${range}.`);
      bumpData();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const printMade = async () => {
    const ids = result?.invoiceIds ?? [];
    if (!ids.length) return;
    if (ids.length > PRINT_WARN) {
      const ok = await dialogs.confirm({
        title: `Print ${plural(ids.length, "fee voucher")}?`,
        message:
          "Printing this many at once can take a long time and may slow the computer down. Saving them as PDF files is quicker, and the files can be printed or sent to parents later.",
        confirmLabel: "Print anyway",
        cancelLabel: "Go back",
      });
      if (!ok) return;
    }
    onClose();
    await printVouchers(ids);
  };

  const classLabel = allTicked
    ? "All classes"
    : allClasses
        .filter((c) => chosen.has(c.id))
        .map((c) => c.name)
        .join(", ");
  const whoLabel =
    who === "campus"
      ? `Whole campus${campus.name ? ` (${campus.name})` : ""}`
      : who === "student"
        ? student
          ? `${student.name}, Adm. ${student.admissionNo}`
          : "One student"
        : classLabel;

  let footer: ReactNode;
  if (step === "form") {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" loading={busy} onClick={() => void check()}>
          Next: check
        </Button>
      </>
    );
  } else if (step === "preview") {
    footer = (
      <>
        <Button variant="ghost" disabled={busy} onClick={() => setStep("form")}>
          Back
        </Button>
        <Button variant="primary" icon={FilePlus2} loading={busy} disabled={!preview?.created} onClick={() => void make()}>
          Make vouchers
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {!!result?.invoiceIds.length && (
          <>
            <Button icon={FileDown} onClick={() => onSavePdf({ invoiceIds: result.invoiceIds, period, months })}>
              Save as PDF files
            </Button>
            <Button variant="primary" icon={Printer} onClick={() => void printMade()}>
              Print these vouchers
            </Button>
          </>
        )}
      </>
    );
  }

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title="Make monthly vouchers"
      subtitle={step === "form" ? "Make the fee vouchers for one month, or for up to 12 months in a row." : range}
      size="lg"
      footer={footer}
    >
      {step === "form" && (
        <div className="space-y-5">
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">Make vouchers for</p>
            <Segmented
              label="Make vouchers for"
              value={who}
              onChange={(v) => {
                setWho(v);
                setErr(null);
              }}
              options={[
                ["campus", "Whole campus"],
                ["classes", "Chosen classes"],
                ["student", "One student"],
              ]}
            />
          </div>

          {who === "classes" && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[13px] font-medium text-ink-700">Classes</span>
                {allClasses.length > 0 && (
                  <button
                    type="button"
                    className="text-[13px] font-medium text-brand-700 hover:underline"
                    onClick={() => setPicked(allTicked ? new Set() : new Set(allClasses.map((c) => c.id)))}
                  >
                    {allTicked ? "Untick all" : "Tick all"}
                  </button>
                )}
              </div>
              <div className="max-h-[220px] overflow-y-auto rounded-xl border border-ink-200 p-3">
                {classes.loading && !classes.data ? (
                  <p className="py-3 text-center text-sm text-ink-500">Loading classes</p>
                ) : allClasses.length === 0 ? (
                  <p className="py-3 text-center text-sm text-ink-500">No classes have been added yet.</p>
                ) : (
                  <div className="grid grid-cols-3 gap-x-4 gap-y-2.5">
                    {allClasses.map((c) => (
                      <Checkbox
                        key={c.id}
                        checked={chosen.has(c.id)}
                        onChange={(v) => toggle(c.id, v)}
                        label={
                          <span>
                            {c.name} <span className="text-xs text-ink-400">({c.studentCount})</span>
                          </span>
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {who === "student" &&
            (student ? (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-ink-200 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-900">{student.name}</p>
                  <p className="text-xs text-ink-500">
                    Adm. {student.admissionNo}
                    {student.className && `, ${[student.className, student.section].filter(Boolean).join(" ")}`}
                    {student.feeStart && `, fees start from ${periodLong(student.feeStart)}`}
                  </p>
                </div>
                <Button size="sm" variant="ghost" aria-label="Choose another student for the vouchers" onClick={() => setStudent(null)}>
                  Change
                </Button>
              </div>
            ) : (
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-ink-700">
                  Student<span className="ml-0.5 text-brand-600">*</span>
                </p>
                <StudentPicker onPick={setStudent} />
              </div>
            ))}

          <div className="grid grid-cols-2 gap-3">
            <Field label="First month" required>
              <Input
                type="month"
                aria-label="First month of the vouchers"
                value={period}
                onChange={(e) => {
                  setPeriod(e.target.value);
                  setDueDate(dueDateFor(e.target.value, settings.voucher_due_day));
                }}
              />
            </Field>
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink-700">How many months?</p>
              <div className="flex items-center gap-2">
                <Segmented
                  label="How many months"
                  value={monthsChoice}
                  onChange={setMonthsChoice}
                  options={[
                    ["1", "1 month"],
                    ["12", "12 months"],
                    ["custom", "Other"],
                  ]}
                />
                {monthsChoice === "custom" && (
                  <div className="w-[120px]">
                    <Select aria-label="Number of months of vouchers" value={customMonths} onChange={(e) => setCustomMonths(Number(e.target.value))}>
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n === 1 ? "1 month" : `${n} months`}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
              </div>
            </div>
          </div>
          {months > 1 && range && <p className="-mt-2 text-xs text-ink-500">Vouchers for {range}, one for each month.</p>}

          <div className={cn("grid gap-3", months > 1 ? "grid-cols-3" : "grid-cols-2")}>
            <Field label={months > 1 ? "Issue date, first month" : "Issue date"} required>
              <Input type="date" aria-label="Issue date of the first month" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </Field>
            <Field label={months > 1 ? "Due date, first month" : "Due date"} required>
              <Input type="date" aria-label="Due date of the first month" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
            {months > 1 && (
              <Field label="Due day for later months" hint="Later months are dated the 1st and due on this day.">
                <Input
                  type="number"
                  min={1}
                  max={28}
                  aria-label="Due day for later months"
                  value={dueDay}
                  onChange={(e) => setDueDay(e.target.value.replace(/\D/g, "").slice(0, 2))}
                />
              </Field>
            )}
          </div>

          <Field label="Note on the vouchers" hint="Optional. Printed on each voucher made now.">
            <Input aria-label="Note on the vouchers" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. School will be closed from 1 to 5 June" />
          </Field>

          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}

      {step === "preview" && preview && (
        <div className="space-y-4">
          {preview.created > 0 ? (
            <Notice tone="info" title="Please check before making the vouchers">
              {plural(preview.created, "fee voucher")} will be made, total {money(preview.totalAmount)}.
            </Notice>
          ) : (
            <Notice tone="warning" title="No new vouchers to make">
              Every chosen student already has a voucher for {months > 1 ? "these months" : periodLong(period)}, has no fees set, or their fees start
              from a later month.
            </Notice>
          )}
          <dl className="divide-y divide-ink-100 rounded-xl border border-ink-200 text-sm">
            <PreviewRow label={months > 1 ? "Months" : "Month"} value={range} />
            <PreviewRow label="For" value={whoLabel} />
            <PreviewRow label={months > 1 ? "First month issue date and due date" : "Issue date and due date"} value={`${fmtDate(issueDate)} to ${fmtDate(dueDate)}`} />
            {months > 1 && <PreviewRow label="Later months" value={`Dated the 1st, due on day ${dueDayNum}`} />}
            <PreviewRow label="Studying students" value={preview.students.toLocaleString("en-US")} />
            <PreviewRow label="New fee vouchers" value={preview.created.toLocaleString("en-US")} strong />
            <PreviewRow label="Total amount" value={money(preview.totalAmount)} strong />
          </dl>

          {preview.months.length > 1 && (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink-700">Month by month</p>
              <div className="max-h-[260px] overflow-y-auto rounded-xl border border-ink-200">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-ink-50 text-xs text-ink-500">
                      <th className="px-4 py-2 text-left font-medium">Month</th>
                      <th className="px-4 py-2 text-right font-medium">New vouchers</th>
                      <th className="px-4 py-2 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.months.map((m) => (
                      <tr key={m.period} className="border-t border-ink-100">
                        <td className="px-4 py-2 text-ink-800">{periodLong(m.period)}</td>
                        <td className={cn("num px-4 py-2 text-right", m.created ? "text-ink-900" : "text-ink-400")}>{m.created.toLocaleString("en-US")}</td>
                        <td className={cn("num px-4 py-2 text-right", m.created ? "text-ink-900" : "text-ink-400")}>{money(m.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {(preview.skippedExisting > 0 || preview.skippedEmpty > 0 || preview.skippedNotStarted > 0) && (
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-600">
              {preview.skippedExisting > 0 && (
                <li>
                  {plural(preview.skippedExisting, "fee voucher")} {preview.skippedExisting === 1 ? "was" : "were"} already made earlier, so{" "}
                  {preview.skippedExisting === 1 ? "it is" : "they are"} skipped and left as they are.
                </li>
              )}
              {preview.skippedEmpty > 0 && (
                <li>
                  {plural(preview.skippedEmpty, "fee voucher")} would have no fees in {preview.skippedEmpty === 1 ? "it" : "them"} (no fees are set for that
                  student and month), so {preview.skippedEmpty === 1 ? "it is" : "they are"} not made.
                </li>
              )}
              {preview.skippedNotStarted > 0 && (
                <li>
                  {plural(preview.skippedNotStarted, "fee voucher")} would be for a month before the student's "fees start from" month, so{" "}
                  {preview.skippedNotStarted === 1 ? "it is" : "they are"} not made.
                </li>
              )}
            </ul>
          )}
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}

      {step === "done" && result && (
        <div className="py-4 text-center">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <CheckCircle2 size={24} />
          </span>
          <p className="mt-3 text-[15px] font-semibold text-ink-900">
            {plural(result.created, "fee voucher")} made for {range}
          </p>
          <p className="mt-1 text-sm text-ink-500">
            Total {money(result.totalAmount)}. Print them now, save them as PDF files to send to parents, or do it later from this screen.
          </p>
          {result.invoiceIds.length > PRINT_WARN && (
            <p className="mt-2 text-sm text-amber-700">That is a lot to print at once. Saving them as PDF files is quicker.</p>
          )}
        </div>
      )}
    </Modal>
  );
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-ink-200 bg-ink-50 p-0.5">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          aria-label={`${label}: ${text}`}
          onClick={() => onChange(v)}
          className={cn(
            "rounded-md px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
            value === v ? "bg-white text-ink-900 shadow-sm" : "text-ink-500 hover:text-ink-800",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function PreviewRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5">
      <dt className="text-ink-500">{label}</dt>
      <dd className={cn("num text-right", strong ? "font-semibold text-ink-900" : "text-ink-800")}>{value}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- extra charge

function ExtraChargeModal({ onClose }: { onClose: () => void }) {
  const { bumpData } = useApp();
  const toast = useToast();
  const classes = useLoad(() => api.listClasses(), []);
  const heads = useLoad(() => api.listFeeHeads(), []);

  const [who, setWho] = useState<"class" | "students">("class");
  const [classId, setClassId] = useState("");
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [feeHeadId, setFeeHeadId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [billNow, setBillNow] = useState(false);
  const [dueDate, setDueDate] = useState(addDays(today(), 7));
  const [step, setStep] = useState<"form" | "review">("form");
  const [targets, setTargets] = useState<StudentRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const headName = heads.data?.find((h) => h.id === feeHeadId)?.name ?? "";
  const desc = description.trim() || headName;
  const amountM = toMinor(amount);
  const className = classes.data?.find((c) => c.id === classId)?.name ?? "";

  const review = async () => {
    setErr(null);
    if (who === "class" && !classId) return setErr("Please choose a class.");
    if (who === "students" && students.length === 0) return setErr("Please add at least one student.");
    if (!desc) return setErr("Please choose a fee type or write what the charge is for.");
    if (Number.isNaN(amountM) || amountM <= 0) return setErr("Please enter an amount greater than zero.");
    if (billNow && !dueDate) return setErr("Please choose a due date.");
    setBusy(true);
    try {
      const list = who === "class" ? await api.listStudents({ classId, status: "active" }) : students;
      if (list.length === 0) {
        setErr("There are no studying students in this class.");
      } else {
        setTargets(list);
        setStep("review");
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setErr(null);
    setBusy(true);
    try {
      const n = await api.addCharges({
        studentIds: targets.map((s) => s.id),
        feeHeadId,
        description: desc,
        amount: amountM,
        billNow,
        dueDate: billNow ? dueDate : "",
      });
      toast.success(`${desc} added for ${plural(n, "student")}.`);
      bumpData();
      onClose();
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };

  const names = targets.slice(0, 6).map((s) => s.name);
  const forText =
    who === "class"
      ? `All ${plural(targets.length, "studying student")} of ${className}`
      : `${names.join(", ")}${targets.length > names.length ? ` and ${targets.length - names.length} more` : ""}`;

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title="Add extra charge"
      subtitle={step === "form" ? "For example an annual function fee, lab fee or a lost book." : "Please check before adding."}
      size="md"
      footer={
        step === "form" ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void review()}>
              Next: check
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setStep("form")}>
              Back
            </Button>
            <Button variant="primary" icon={PlusCircle} loading={busy} onClick={() => void save()}>
              Add charge
            </Button>
          </>
        )
      }
    >
      {step === "form" ? (
        <div className="space-y-5">
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">Who should pay it?</p>
            <div className="inline-flex rounded-lg border border-ink-200 bg-ink-50 p-0.5">
              {(
                [
                  ["class", "A whole class"],
                  ["students", "Chosen students"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setWho(v)}
                  className={cn(
                    "rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors",
                    who === v ? "bg-white text-ink-900 shadow-sm" : "text-ink-500 hover:text-ink-800",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {who === "class" ? (
            <Field label="Class" required hint="The charge is added for every studying student of this class.">
              <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
                <option value="">Choose a class</option>
                {(classes.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({plural(c.studentCount, "student")})
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink-700">
                Students<span className="ml-0.5 text-brand-600">*</span>
              </p>
              <StudentPicker onPick={(s) => setStudents((xs) => (xs.some((x) => x.id === s.id) ? xs : [...xs, s]))} />
              {students.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {students.map((s) => (
                    <span key={s.id} className="inline-flex items-center gap-1.5 rounded-full bg-ink-100 py-1 pr-1 pl-3 text-sm text-ink-800">
                      {s.name}
                      <span className="text-xs text-ink-500">{[s.className, s.section].filter(Boolean).join(" ")}</span>
                      <button
                        type="button"
                        title="Remove"
                        onClick={() => setStudents((xs) => xs.filter((x) => x.id !== s.id))}
                        className="rounded-full p-0.5 text-ink-400 hover:bg-ink-200 hover:text-ink-700"
                      >
                        <X size={14} />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 text-xs text-ink-500">Search and choose each student who should pay.</p>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Fee type" hint="Optional">
              <Select value={feeHeadId} onChange={(e) => setFeeHeadId(e.target.value)}>
                <option value="">No fee type</option>
                {(heads.data ?? [])
                  .filter((h) => h.active)
                  .map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Amount for each student" required>
              <MoneyInput value={amount} onChange={setAmount} />
            </Field>
          </div>

          <Field label="What is it for?" required={!feeHeadId} hint={feeHeadId && !description.trim() ? `"${headName}" will be shown on the voucher.` : undefined}>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Annual function, Science lab, Lost library book" />
          </Field>

          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">When should it be paid?</p>
            <div className="grid grid-cols-2 gap-3">
              <Choice active={!billNow} onClick={() => setBillNow(false)} title="Add to the next monthly voucher" text="It will be printed on the next fee voucher." />
              <Choice active={billNow} onClick={() => setBillNow(true)} title="Make a separate voucher now" text="A new fee voucher is made today for this charge." />
            </div>
          </div>

          {billNow && (
            <Field label="Due date" required className="w-[200px]">
              <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
          )}

          {err && <Notice tone="error">{err}</Notice>}
        </div>
      ) : (
        <div className="space-y-4">
          <dl className="divide-y divide-ink-100 rounded-xl border border-ink-200 text-sm">
            <PreviewRow label="For" value={forText} />
            <PreviewRow label="Charge" value={feeHeadId && headName !== desc ? `${desc} (${headName})` : desc} />
            <PreviewRow label="Amount for each student" value={money(amountM)} />
            <PreviewRow label="Total for all students" value={money(amountM * targets.length)} strong />
            <PreviewRow
              label="How it is billed"
              value={billNow ? `A separate fee voucher for each student, due ${fmtDate(dueDate)}` : "Added to each student's next monthly voucher"}
            />
          </dl>
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}
    </Modal>
  );
}

function Choice({ active, onClick, title, text }: { active: boolean; onClick: () => void; title: string; text: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
        active ? "border-brand-300 bg-brand-50/50" : "border-ink-200 hover:border-ink-300",
      )}
    >
      <span className={cn("mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", active ? "border-brand-600" : "border-ink-300")}>
        {active && <span className="h-2 w-2 rounded-full bg-brand-600" />}
      </span>
      <span>
        <span className="block text-sm font-medium text-ink-900">{title}</span>
        <span className="mt-0.5 block text-xs text-ink-500">{text}</span>
      </span>
    </button>
  );
}
