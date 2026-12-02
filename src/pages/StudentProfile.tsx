// One student's fee account: vouchers, payments, statement, details, and the actions
// the office takes for a student (collect, edit, remind, extra charges, own fees, vouchers).
import { useLayoutEffect, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  CircleCheck,
  Ellipsis,
  FileDown,
  FilePlus,
  FilePlus2,
  FileText,
  Hash,
  HandCoins,
  Landmark,
  MessageCircle,
  Pencil,
  Phone,
  Printer,
  School,
  Trash2,
  User,
  Users,
  Wallet,
} from "lucide-react";
import {
  api,
  errorText,
  type Charge,
  type Concession,
  type FeeHead,
  type GenerateResult,
  type InvoiceRow,
  type LedgerEntry,
  type PaymentRow,
  type Student,
  type StudentFee,
  type StudentRow,
} from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import {
  addMonths,
  currentPeriod,
  fillTemplate,
  fmtDate,
  fmtDateTime,
  lastOfMonth,
  methodLabel,
  minorToInput,
  money,
  periodLong,
  STATUS_LABELS,
  today,
  toMinor,
  whatsappLink,
} from "../lib/format";
import { useDocPrinters } from "../lib/docs";
import {
  Avatar,
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  IconButton,
  Input,
  KeyValue,
  LoadingBlock,
  Menu,
  MenuItem,
  Modal,
  MoneyInput,
  Notice,
  Select,
  StatCard,
  Tabs,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";
import { ChallanExportModal } from "../components/ChallanExport";
import { BankPaymentModal } from "../components/BankPayment";
import { BalanceText, ChoiceCard, classLabel, concessionText, feeMonthsHint, StatusBadge, StudentFormModal } from "./Students";

type TabId = "vouchers" | "payments" | "statement" | "details";
const TAB_IDS: TabId[] = ["vouchers", "payments", "statement", "details"];

function VoucherStatus({ inv }: { inv: InvoiceRow }) {
  if (inv.status === "paid") return <Badge tone="green">Paid</Badge>;
  if (inv.overdue) return <Badge tone="red">Overdue</Badge>;
  if (inv.status === "partial") return <Badge tone="amber">Part paid</Badge>;
  return <Badge tone="gray">Unpaid</Badge>;
}

/** Shows the friendly payment method name, e.g. "(bank)" becomes "(bank deposit)". */
function ledgerDetails(e: LedgerEntry): string {
  if (e.kind !== "payment") return e.description;
  return e.description.replace(/\(([^)]+)\)$/, (_, m: string) => `(${methodLabel(m).toLowerCase()})`);
}

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + n);
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/** The school's usual due day of the month (1 to 28). */
function usualDueDay(setting: string | undefined): number {
  return Math.min(28, Math.max(1, parseInt(setting ?? "", 10) || 10));
}

/**
 * Due date for the first month: the school's due day (never past the month's last day). If that day
 * has already passed, parents get a week from today instead.
 */
function dueDateFor(period: string, dueDay: string | undefined): string {
  if (!period) return "";
  const last = Number(lastOfMonth(period).slice(8));
  const usual = `${period}-${String(Math.min(usualDueDay(dueDay), last)).padStart(2, "0")}`;
  return usual < today() ? addDays(today(), 7) : usual;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Active monthly fee types in voucher order. */
function monthlyHeadsOf(heads: FeeHead[]): FeeHead[] {
  return heads.filter((h) => h.active && h.frequency === "monthly").sort((a, b) => a.sortOrder - b.sortOrder);
}

/** The student's own amount for a fee type, or the class amount when none is saved (as fee vouchers do). */
function ownFeeOf(headId: string, fees: StudentFee[], classFees: StudentFee[]): number {
  return fees.find((f) => f.feeHeadId === headId)?.amount ?? classFees.find((f) => f.feeHeadId === headId)?.amount ?? 0;
}

export function StudentProfilePage() {
  const { route, back, go, can, settings, campus, bumpData } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();
  const { printReceipt, printVouchers, printStatement } = useDocPrinters();
  const id = route.id ?? "";
  const canEdit = can("accountant");

  const [tab, setTab] = useState<TabId>(TAB_IDS.includes(route.tab as TabId) ? (route.tab as TabId) : "vouchers");
  const [editing, setEditing] = useState(false);
  const [charging, setCharging] = useState(false);
  const [makingVouchers, setMakingVouchers] = useState(false);
  /** Open "Confirm bank payment"; `invoice` when started from one fee voucher. */
  const [bankFor, setBankFor] = useState<{ invoice?: InvoiceRow } | null>(null);
  const [pdfFor, setPdfFor] = useState<{ period: string; months: number } | null>(null);
  const [feeEdit, setFeeEdit] = useState<FeeHead | null>(null);

  const detail = useLoad(() => api.getStudent(id), [id]);
  const account = useLoad(() => api.studentAccount(id), [id]);
  const heads = useLoad(() => api.listFeeHeads(), []);

  const backLink = (
    <button type="button" onClick={back} className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-500 transition-colors hover:text-ink-800">
      <ArrowLeft size={16} />
      Back
    </button>
  );

  if (!id) {
    return (
      <>
        {backLink}
        <EmptyState icon={User} title="No student chosen" text="Open a student from the student list." action={<Button onClick={() => go("students")}>Go to students</Button>} />
      </>
    );
  }

  const d = detail.data;
  const a = account.data;
  const loadError = (!d && detail.error) || (!a && account.error);
  if (loadError) {
    return (
      <>
        {backLink}
        <div className="max-w-xl">
          <Notice tone="error" title="This student could not be opened">
            {loadError}
          </Notice>
          <div className="mt-4 flex gap-2">
            <Button
              onClick={() => {
                void detail.reload();
                void account.reload();
              }}
            >
              Try again
            </Button>
            <Button variant="ghost" onClick={() => go("students")}>
              Go to students
            </Button>
          </div>
        </div>
      </>
    );
  }
  if (!d || !a) {
    return (
      <>
        {backLink}
        <LoadingBlock text="Opening fee account" />
      </>
    );
  }

  const s = d.student;
  const classText = classLabel(d.className, s.section) || "No class";
  const balance = a.balance;
  const feeHeads = heads.data ?? [];
  const invoices = [...a.invoices].sort((x, y) => y.period.localeCompare(x.period) || y.createdAt - x.createdAt);
  const livePayments = a.payments.filter((p) => !p.voided);
  const monthlyHeads = monthlyHeadsOf(feeHeads);
  const usualMonthly = monthlyHeads.filter((h) => !h.months).reduce((t, h) => t + ownFeeOf(h.id, d.fees, d.classFees), 0);
  const pendingTotal = a.pendingCharges.reduce((t, c) => t + c.amount, 0);

  // ------------------------------------------------ actions

  const sendReminder = async () => {
    const text = fillTemplate(settings.reminder_template ?? "", {
      guardian: s.fatherName || "Parent",
      student: s.name,
      class: classText,
      amount: money(balance),
      school: settings.school_name ?? "",
      campus: campus.name,
    });
    const link = whatsappLink(s.phone, text, settings.phone_country_code);
    if (!link) {
      toast.error("This phone number does not look right. Please check it under Edit.");
      return;
    }
    try {
      await openUrl(link);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const removeStudent = async () => {
    const ok = await confirm({
      title: `Delete ${s.name}?`,
      message: (
        <>
          <p>The student, their fee vouchers and any extra charges waiting will be removed. This cannot be undone.</p>
          <p className="mt-2">If the student has left, you can mark them as left school under Edit instead.</p>
        </>
      ),
      confirmLabel: "Delete student",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.deleteStudent(s.id);
      toast.success(`${s.name} has been deleted.`);
      bumpData();
      go("students");
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const removeCharge = async (c: Charge) => {
    const ok = await confirm({
      title: "Remove this extra charge?",
      message: (
        <p>
          <span className="font-medium text-ink-800">{c.description}</span> of {money(c.amount)} will not be added to the next fee voucher.
        </p>
      ),
      confirmLabel: "Remove charge",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api.deleteCharge(c.id);
      toast.success("Extra charge removed.");
      bumpData();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  // ------------------------------------------------ tables

  const voucherColumns: Column<InvoiceRow>[] = [
    { key: "month", header: "Month", cell: (r) => <span className="font-medium text-ink-800">{r.periodLabel}</span> },
    { key: "no", header: "Voucher no.", cell: (r) => <span className="num text-ink-600">{r.number}</span> },
    { key: "total", header: "Total", align: "right", cell: (r) => money(r.total) },
    { key: "paid", header: "Paid", align: "right", cell: (r) => (r.paid ? money(r.paid) : <span className="text-ink-400">{money(0)}</span>) },
    {
      key: "due",
      header: "Still due",
      align: "right",
      cell: (r) => (r.balance > 0 ? <span className="font-medium text-brand-700">{money(r.balance)}</span> : <span className="text-ink-400">{money(0)}</span>),
    },
    { key: "dueDate", header: "Due date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.dueDate)}</span> },
    { key: "status", header: "Status", cell: (r) => <VoucherStatus inv={r} /> },
    {
      key: "actions",
      header: "",
      width: "88px",
      align: "right",
      cell: (r) => (
        <span className="flex justify-end gap-1">
          {canEdit && r.balance > 0 && (
            <IconButton icon={Landmark} label={`Confirm bank payment for fee voucher ${r.number}`} onClick={() => setBankFor({ invoice: r })} />
          )}
          <IconButton icon={Printer} label={`Print fee voucher ${r.number}`} onClick={() => void printVouchers([r.id])} />
        </span>
      ),
    },
  ];

  const paymentColumns: Column<PaymentRow>[] = [
    {
      key: "receipt",
      header: "Receipt no.",
      cell: (r) => (
        <span className="inline-flex items-center gap-2">
          <span className="num text-ink-700">{r.receiptNo}</span>
          {r.voided && (
            <span title={r.voidReason ? `Reason: ${r.voidReason}` : undefined}>
              <Badge tone="red">Cancelled</Badge>
            </span>
          )}
        </span>
      ),
    },
    { key: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      cell: (r) => <span className={r.voided ? "text-ink-400 line-through" : "font-medium text-ink-900"}>{money(r.amount)}</span>,
    },
    { key: "method", header: "Method", cell: (r) => methodLabel(r.method) },
    { key: "ref", header: "Reference", cell: (r) => r.reference || <span className="text-ink-300">None</span> },
    { key: "by", header: "Received by", cell: (r) => r.receivedByName },
    {
      key: "print",
      header: "",
      width: "48px",
      align: "right",
      cell: (r) => (r.voided ? null : <IconButton icon={Printer} label={`Print receipt ${r.receiptNo} again`} onClick={() => void printReceipt(r.id)} />),
    },
  ];

  const ledgerColumns: Column<LedgerEntry>[] = [
    { key: "date", header: "Date", cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
    { key: "details", header: "Details", cell: (r) => ledgerDetails(r) },
    { key: "ref", header: "Reference", cell: (r) => <span className="num text-ink-500">{r.reference}</span> },
    { key: "charged", header: "Charged", align: "right", cell: (r) => (r.debit ? money(r.debit) : "") },
    { key: "paid", header: "Paid", align: "right", cell: (r) => (r.credit ? <span className="text-emerald-700">{money(r.credit)}</span> : "") },
    { key: "balance", header: "Balance", align: "right", cell: (r) => <BalanceText balance={r.balance} /> },
  ];

  const sumInvoices = (f: (r: InvoiceRow) => number) => invoices.reduce((t, r) => t + f(r), 0);
  const ledgerCharged = a.ledger.reduce((t, r) => t + r.debit, 0);
  const ledgerPaid = a.ledger.reduce((t, r) => t + r.credit, 0);

  // ------------------------------------------------ page

  return (
    <>
      {backLink}

      <div className="mb-6 flex flex-wrap items-start justify-between gap-5">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar name={s.name} size={56} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[22px] leading-tight font-semibold tracking-tight text-ink-900">{s.name}</h1>
              <StatusBadge status={s.status} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink-500">
              <span className="inline-flex items-center gap-1.5">
                <Hash size={15} className="text-ink-400" />
                Admission no. {s.admissionNo || "not set"}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <School size={15} className="text-ink-400" />
                {classText}
              </span>
              {usualMonthly > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <Wallet size={15} className="text-ink-400" />
                  Monthly fee <span className="num">{money(usualMonthly)}</span>
                </span>
              )}
              {s.fatherName && (
                <span className="inline-flex items-center gap-1.5">
                  <User size={15} className="text-ink-400" />
                  Father / guardian: {s.fatherName}
                </span>
              )}
              {s.phone && (
                <span className="selectable inline-flex items-center gap-1.5">
                  <Phone size={15} className="text-ink-400" />
                  {s.phone}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {balance > 0 && s.phone && (
            <Button icon={MessageCircle} onClick={() => void sendReminder()}>
              WhatsApp reminder
            </Button>
          )}
          <Button icon={Printer} onClick={() => void printStatement(s.id)}>
            Print statement
          </Button>
          {canEdit && s.status === "active" && (
            <Button icon={FilePlus2} onClick={() => setMakingVouchers(true)}>
              Make fee vouchers
            </Button>
          )}
          {canEdit && (
            <Button icon={Landmark} onClick={() => setBankFor({})}>
              Confirm bank payment
            </Button>
          )}
          {canEdit && (
            <Button icon={FilePlus} onClick={() => setCharging(true)}>
              Add extra charge
            </Button>
          )}
          {canEdit && (
            <Button icon={Pencil} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
          {canEdit && (
            <Button variant="primary" icon={Wallet} onClick={() => go("collect", { id: s.id })}>
              Collect fee
            </Button>
          )}
          {can("admin") && (
            <Menu
              width={210}
              trigger={(open) => (
                <button
                  type="button"
                  title="More"
                  aria-label="More"
                  className={
                    "inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors " +
                    (open ? "border-ink-300 bg-ink-100 text-ink-800" : "border-ink-200 bg-white text-ink-600 hover:bg-ink-50")
                  }
                >
                  <Ellipsis size={18} />
                </button>
              )}
            >
              {(close) => (
                <MenuItem
                  icon={Trash2}
                  tone="danger"
                  onClick={() => {
                    close();
                    void removeStudent();
                  }}
                >
                  Delete student
                </MenuItem>
              )}
            </Menu>
          )}
        </div>
      </div>

      <div className="mb-5 grid grid-cols-3 gap-4">
        <StatCard label="Total charged" value={money(a.billed)} icon={FileText} hint={`On ${invoices.length} fee ${invoices.length === 1 ? "voucher" : "vouchers"}`} />
        <StatCard
          label="Total paid"
          value={money(a.paid)}
          icon={CircleCheck}
          tone="green"
          hint={`${livePayments.length} ${livePayments.length === 1 ? "payment" : "payments"}`}
        />
        {balance < 0 ? (
          <StatCard label="Paid in advance" value={money(-balance)} icon={Wallet} tone="green" hint="Will be used on the next fee vouchers" />
        ) : (
          <StatCard
            label="Still due"
            value={balance > 0 ? money(balance) : "Nothing due"}
            icon={HandCoins}
            tone={balance > 0 ? "brand" : "gray"}
            hint={balance > 0 ? "Not paid yet" : "All fees are paid"}
          />
        )}
      </div>

      {a.pendingCharges.length > 0 && (
        <Card
          className="mb-5"
          padded={false}
          title="Extra charges waiting"
          subtitle="These will be added to the next monthly fee voucher. They are not in the totals above yet."
        >
          <ul className="divide-y divide-ink-100">
            {a.pendingCharges.map((c) => (
              <li key={c.id} className="flex items-center gap-4 px-5 py-3">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                  <CalendarClock size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-800">{c.description}</span>
                  <span className="block text-xs text-ink-500">Added {fmtDateTime(c.createdAt)}</span>
                </span>
                <span className="num text-sm font-semibold text-ink-900">{money(c.amount)}</span>
                {canEdit && <IconButton icon={Trash2} tone="danger" label="Remove this charge" onClick={() => void removeCharge(c)} />}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Tabs<TabId>
        value={tab}
        onChange={setTab}
        items={[
          { id: "vouchers", label: "Fee vouchers", count: invoices.length },
          { id: "payments", label: "Payments", count: a.payments.length },
          { id: "statement", label: "Account statement" },
          { id: "details", label: "Details" },
        ]}
      />

      {tab === "vouchers" && (
        <Card padded={false} className="overflow-hidden">
          <DataTable
            columns={voucherColumns}
            rows={invoices}
            rowKey={(r) => r.id}
            empty={
              <EmptyState
                icon={FileText}
                title="No fee vouchers yet"
                text={
                  canEdit && s.status === "active"
                    ? "Fee vouchers are made each month from the Fee vouchers screen, or for this student with Make fee vouchers above."
                    : "Fee vouchers are made each month from the Fee vouchers screen."
                }
              />
            }
            footer={
              <>
                <FootCell colSpan={2}>Total</FootCell>
                <FootCell align="right">{money(sumInvoices((r) => r.total))}</FootCell>
                <FootCell align="right">{money(sumInvoices((r) => r.paid))}</FootCell>
                <FootCell align="right">{money(sumInvoices((r) => Math.max(0, r.balance)))}</FootCell>
                <FootCell colSpan={3} />
              </>
            }
          />
        </Card>
      )}

      {tab === "payments" && (
        <Card padded={false} className="overflow-hidden">
          <DataTable
            columns={paymentColumns}
            rows={a.payments}
            rowKey={(r) => r.id}
            rowClassName={(r) => (r.voided ? "opacity-70" : undefined)}
            empty={<EmptyState icon={Wallet} title="No payments yet" text="Payments show here after fee is collected." />}
            footer={
              <>
                <FootCell colSpan={2}>Total received</FootCell>
                <FootCell align="right">{money(livePayments.reduce((t, p) => t + p.amount, 0))}</FootCell>
                <FootCell colSpan={4} />
              </>
            }
          />
        </Card>
      )}

      {tab === "statement" && (
        <Card padded={false} className="overflow-hidden">
          <DataTable
            columns={ledgerColumns}
            rows={a.ledger}
            rowKey={(r) => `${r.kind}:${r.refId}`}
            empty={<EmptyState icon={FileText} title="Nothing to show yet" text="Fee vouchers and payments will show here in date order." />}
            footer={
              <>
                <FootCell colSpan={3}>Total</FootCell>
                <FootCell align="right">{money(ledgerCharged)}</FootCell>
                <FootCell align="right">{money(ledgerPaid)}</FootCell>
                <FootCell align="right">
                  <BalanceText balance={ledgerCharged - ledgerPaid} />
                </FootCell>
              </>
            }
          />
        </Card>
      )}

      {tab === "details" && (
        <DetailsTab
          student={s}
          className={d.className}
          concessions={d.concessions}
          siblings={d.siblings}
          heads={feeHeads}
          fees={d.fees}
          classFees={d.classFees}
          canEdit={canEdit}
          onEditFee={setFeeEdit}
        />
      )}

      <StudentFormModal open={editing} studentId={s.id} onClose={() => setEditing(false)} />
      <ExtraChargeModal open={charging} student={s} classText={classText} heads={feeHeads} onClose={() => setCharging(false)} />
      <OwnFeeModal
        head={feeEdit}
        student={s}
        current={feeEdit ? ownFeeOf(feeEdit.id, d.fees, d.classFees) : 0}
        classFee={feeEdit ? (d.classFees.find((f) => f.feeHeadId === feeEdit.id)?.amount ?? 0) : 0}
        onClose={() => setFeeEdit(null)}
      />
      <StudentVouchersModal
        open={makingVouchers}
        student={s}
        existingPeriods={invoices.map((i) => i.period)}
        pendingTotal={pendingTotal}
        onClose={() => setMakingVouchers(false)}
        onSavePdf={(period, months) => {
          setMakingVouchers(false);
          setPdfFor({ period, months });
        }}
      />
      <ChallanExportModal
        open={!!pdfFor}
        onClose={() => setPdfFor(null)}
        initialScope={{ kind: "student", studentId: s.id, studentName: s.name }}
        initialPeriod={pdfFor?.period}
        initialMonths={pdfFor?.months}
      />
      <BankPaymentModal open={!!bankFor} onClose={() => setBankFor(null)} studentId={s.id} invoice={bankFor?.invoice} onSaved={() => bumpData()} />
    </>
  );
}

// ---------------------------------------------------------------- monthly fees

function MonthlyFeesCard({
  student: s,
  heads,
  fees,
  classFees,
  canEdit,
  onEdit,
}: {
  student: Student;
  heads: FeeHead[];
  fees: StudentFee[];
  classFees: StudentFee[];
  canEdit: boolean;
  onEdit: (h: FeeHead) => void;
}) {
  const shown = monthlyHeadsOf(heads).filter((h) => fees.some((f) => f.feeHeadId === h.id) || classFees.some((f) => f.feeHeadId === h.id));
  const usual = shown.filter((h) => !h.months).reduce((t, h) => t + ownFeeOf(h.id, fees, classFees), 0);
  return (
    <Card title="Monthly fees" subtitle="This student's own fees. Concessions are taken off these." padded={false}>
      {shown.length === 0 ? (
        <p className="px-5 py-4 text-sm text-ink-500">No monthly fees are set for this student or the class.</p>
      ) : (
        <ul className="divide-y divide-ink-100">
          {shown.map((h) => {
            const amount = ownFeeOf(h.id, fees, classFees);
            const classFee = classFees.find((f) => f.feeHeadId === h.id)?.amount ?? 0;
            const months = feeMonthsHint(h);
            return (
              <li key={h.id} className="flex items-center gap-3 px-5 py-3">
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-sm font-medium text-ink-800">{h.name}</span>
                  {months && <span className="mt-0.5 block text-xs text-ink-500">{months}</span>}
                </span>
                <span className="text-right leading-tight">
                  <span className="num block text-sm font-semibold text-ink-900">{money(amount)}</span>
                  {classFee > 0 && classFee !== amount && (
                    <span className="mt-0.5 block text-[11px] text-ink-400">
                      New admissions pay <span className="num">{money(classFee)}</span>
                    </span>
                  )}
                </span>
                {canEdit && <IconButton icon={Pencil} label={`Change ${h.name}`} onClick={() => onEdit(h)} />}
              </li>
            );
          })}
        </ul>
      )}
      <div className="space-y-1.5 border-t border-ink-100 bg-ink-50/60 px-5 py-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-600">Usual monthly fee</span>
          <span className="num font-semibold text-ink-900">{money(usual)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-600">Fees start from</span>
          <span className="text-ink-800">{s.feeStart ? periodLong(s.feeStart) : "Admission month"}</span>
        </div>
      </div>
    </Card>
  );
}

function OwnFeeModal({
  head,
  student,
  current,
  classFee,
  onClose,
}: {
  head: FeeHead | null;
  student: Student;
  current: number;
  classFee: number;
  onClose: () => void;
}) {
  const { bumpData } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!head) return;
    setValue(minorToInput(current));
    setBusy(false);
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head]);

  const save = async () => {
    if (!head) return;
    setErr(null);
    const amount = toMinor(value);
    if (Number.isNaN(amount) || amount < 0) return setErr("Please enter a valid amount.");
    if (amount === current) return onClose();
    const ok = await confirm({
      title: `Change ${head.name} for ${student.name}?`,
      message: (
        <>
          <p>
            {money(current)} changes to <span className="font-medium text-ink-800">{money(amount)}</span>{" "}
            {head.months ? "in the months it is charged" : "every month"}.
          </p>
          <p className="mt-2">Fee vouchers made from now on use the new amount. Fee vouchers already made do not change.</p>
        </>
      ),
      confirmLabel: "Change fee",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.setStudentFee(student.id, head.id, amount);
      toast.success(`${head.name} for ${student.name} is now ${money(amount)}.`);
      bumpData();
      onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!head}
      onClose={onClose}
      dismissable={!busy}
      size="sm"
      title={head ? `Change ${head.name}` : ""}
      subtitle={student.name}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      {head && (
        <div className="space-y-4">
          <Field
            label="This student's amount"
            hint={classFee > 0 && classFee !== current ? `New admissions to this class pay ${money(classFee)}.` : feeMonthsHint(head) || undefined}
          >
            <MoneyInput
              autoFocus
              label={`${head.name} new amount`}
              value={value}
              onChange={(v) => {
                setValue(v);
                setErr(null);
              }}
            />
          </Field>
          <p className="text-sm text-ink-600">
            Now <span className="num font-medium text-ink-800">{money(current)}</span>. A concession, if any, is still taken off the new amount.
          </p>
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- fee vouchers for this student

type MonthLine = { period: string; status: "made" | "before" | "existing" | "empty"; amount: number };

function StudentVouchersModal({
  open,
  student: s,
  existingPeriods,
  pendingTotal,
  onClose,
  onSavePdf,
}: {
  open: boolean;
  student: Student;
  /** Months that already have a fee voucher. */
  existingPeriods: string[];
  /** Extra charges waiting for the next fee voucher. */
  pendingTotal: number;
  onClose: () => void;
  onSavePdf: (period: string, months: number) => void;
}) {
  const { settings, bumpData } = useApp();
  const toast = useToast();
  const { printVouchers } = useDocPrinters();
  const firstAllowed = s.feeStart && s.feeStart > currentPeriod() ? s.feeStart : currentPeriod();

  const [period, setPeriod] = useState(firstAllowed);
  const [months, setMonths] = useState(1);
  const [issueDate, setIssueDate] = useState(today());
  const [dueDate, setDueDate] = useState(() => dueDateFor(firstAllowed, settings.voucher_due_day));
  const [step, setStep] = useState<"form" | "check" | "done">("form");
  const [check, setCheck] = useState<GenerateResult | null>(null);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    setPeriod(firstAllowed);
    setMonths(1);
    setIssueDate(today());
    setDueDate(dueDateFor(firstAllowed, settings.voucher_due_day));
    setStep("form");
    setCheck(null);
    setResult(null);
    setBusy(false);
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const lastPeriod = period ? addMonths(period, months - 1) : "";
  const span = !period ? "" : months === 1 ? periodLong(period) : `${periodLong(period)} to ${periodLong(lastPeriod)}`;
  const input = { period, months, classIds: [], studentIds: [s.id], issueDate, dueDate, dueDay: 0, note: "" };

  const runCheck = async () => {
    setErr(null);
    if (!period) return setErr("Please choose the first month.");
    if (!issueDate || !dueDate) return setErr("Please choose the issue date and the due date.");
    if (dueDate < issueDate) return setErr("The due date cannot be before the issue date.");
    setBusy(true);
    try {
      setCheck(await api.generateVouchers({ ...input, dryRun: true }));
      setStep("check");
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
      toast.success(`${plural(r.created, "fee voucher", "fee vouchers")} made for ${s.name}.`);
      bumpData();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const linesOf = (r: GenerateResult): MonthLine[] =>
    Array.from({ length: months }, (_, i) => {
      const p = addMonths(period, i);
      const m = r.months.find((x) => x.period === p);
      if (m && m.created > 0) return { period: p, status: "made", amount: m.amount };
      if (s.feeStart && p < s.feeStart) return { period: p, status: "before", amount: 0 };
      if (existingPeriods.includes(p)) return { period: p, status: "existing", amount: 0 };
      return { period: p, status: "empty", amount: 0 };
    });

  const shown = step === "done" ? result : check;
  const lines = shown ? linesOf(shown) : [];

  let footer: ReactNode;
  if (step === "form") {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" loading={busy} onClick={() => void runCheck()}>
          Next: check
        </Button>
      </>
    );
  } else if (step === "check") {
    footer = (
      <>
        <Button variant="ghost" disabled={busy} onClick={() => setStep("form")}>
          Back
        </Button>
        <Button variant="primary" icon={FilePlus2} loading={busy} disabled={!check?.created} onClick={() => void make()}>
          Make {check?.created ? plural(check.created, "fee voucher", "fee vouchers") : "fee vouchers"}
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {!!result?.created && (
          <>
            <Button icon={FileDown} onClick={() => onSavePdf(period, months)}>
              Save as PDF
            </Button>
            <Button
              variant="primary"
              icon={Printer}
              onClick={() => {
                const ids = result.invoiceIds;
                onClose();
                void printVouchers(ids);
              }}
            >
              Print
            </Button>
          </>
        )}
      </>
    );
  }

  const dueDay = usualDueDay(settings.voucher_due_day);

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissable={!busy}
      title="Make fee vouchers"
      subtitle={step === "form" ? `For ${s.name} only.` : `${s.name}, ${span}`}
      footer={footer}
    >
      {step === "form" && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <Field
              label="First month"
              required
              hint={s.feeStart ? `Fees start from ${periodLong(s.feeStart)}. No fee vouchers are made before it.` : undefined}
            >
              <Input
                type="month"
                value={period}
                onChange={(e) => {
                  setPeriod(e.target.value);
                  setDueDate(dueDateFor(e.target.value, settings.voucher_due_day));
                }}
              />
            </Field>
            <Field label="Number of months" hint={period ? span : undefined}>
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <Select aria-label="Number of months" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {plural(n, "month", "months")}
                      </option>
                    ))}
                  </Select>
                </div>
                <Button size="sm" variant={months === 12 ? "subtle" : "secondary"} onClick={() => setMonths(12)}>
                  12 months
                </Button>
              </div>
            </Field>
            <Field label="Issue date" required>
              <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </Field>
            <Field label={months > 1 ? "Due date of the first month" : "Due date"} required>
              <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </Field>
          </div>
          {months > 1 && (
            <p className="text-sm text-ink-500">
              Later months are issued on the 1st of the month and are due on day {dueDay} of that month.
            </p>
          )}
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}

      {step !== "form" && shown && (
        <div className="space-y-4">
          {step === "done" ? (
            <div className="flex items-center gap-3 rounded-xl bg-emerald-50 px-4 py-3">
              <CheckCircle2 size={20} className="shrink-0 text-emerald-600" />
              <p className="text-sm text-emerald-900">
                <span className="font-semibold">{plural(shown.created, "fee voucher", "fee vouchers")} made</span>, total{" "}
                <span className="num font-semibold">{money(shown.totalAmount)}</span>. Print them now, or save them as PDF files to send to parents.
              </p>
            </div>
          ) : shown.created > 0 ? (
            <Notice tone="info" title="Please check before making the fee vouchers">
              {plural(shown.created, "fee voucher", "fee vouchers")} will be made, total {money(shown.totalAmount)}.
            </Notice>
          ) : (
            <Notice tone="warning" title="No new fee vouchers to make">
              Every chosen month already has a fee voucher, is before this student's fees start, or has no fees.
            </Notice>
          )}

          <div className="overflow-hidden rounded-xl border border-ink-200">
            {lines.map((l) => (
              <div key={l.period} className="flex items-center justify-between gap-4 border-t border-ink-100 px-4 py-2.5 text-sm first:border-t-0">
                <span className="font-medium text-ink-800">{periodLong(l.period)}</span>
                <span className="flex items-center gap-3">
                  {l.status === "made" && <span className="num text-ink-900">{money(l.amount)}</span>}
                  <MonthBadge status={l.status} done={step === "done"} />
                </span>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 text-sm text-ink-600">
            {shown.skippedNotStarted > 0 && (
              <p>
                {plural(shown.skippedNotStarted, "month is", "months are")} before this student's fees start ({periodLong(s.feeStart)}), so no fee
                voucher is made for {shown.skippedNotStarted === 1 ? "it" : "them"}.
              </p>
            )}
            {shown.skippedExisting > 0 && (
              <p>
                {plural(shown.skippedExisting, "month already has", "months already have")} a fee voucher. {shown.skippedExisting === 1 ? "It is" : "They are"}{" "}
                left as {shown.skippedExisting === 1 ? "it is" : "they are"}.
              </p>
            )}
            {shown.skippedEmpty > 0 && (
              <p>
                {plural(shown.skippedEmpty, "month has", "months have")} no fees for this student, so nothing is made for{" "}
                {shown.skippedEmpty === 1 ? "it" : "them"}.
              </p>
            )}
            {step === "check" && pendingTotal > 0 && shown.created > 0 && (
              <p>Extra charges waiting ({money(pendingTotal)}) are added to the first new fee voucher and are in the total above.</p>
            )}
          </div>
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}
    </Modal>
  );
}

function MonthBadge({ status, done }: { status: MonthLine["status"]; done: boolean }) {
  if (status === "made") return <Badge tone="green">{done ? "Made" : "Will be made"}</Badge>;
  if (status === "before") return <Badge>Before fees start</Badge>;
  if (status === "existing") return <Badge tone="blue">Already has a fee voucher</Badge>;
  return <Badge tone="amber">No fees this month</Badge>;
}

// ---------------------------------------------------------------- details tab

function DetailsTab({
  student: s,
  className,
  concessions,
  siblings,
  heads,
  fees,
  classFees,
  canEdit,
  onEditFee,
}: {
  student: Student;
  className: string;
  concessions: Concession[];
  siblings: StudentRow[];
  heads: FeeHead[];
  fees: StudentFee[];
  classFees: StudentFee[];
  canEdit: boolean;
  onEditFee: (h: FeeHead) => void;
}) {
  const { go } = useApp();
  const headName = (id: string) => heads.find((h) => h.id === id)?.name ?? "Fee";
  return (
    <div className="grid grid-cols-3 items-start gap-5">
      <Card title="Student details" className="col-span-2">
        <KeyValue
          columns={3}
          items={[
            ["Student name", s.name],
            ["Admission no.", s.admissionNo],
            ["Roll no.", s.rollNo],
            ["Class", className],
            ["Section", s.section],
            ["Status", STATUS_LABELS[s.status] ?? s.status],
            ["Gender", s.gender],
            ["Date of birth", fmtDate(s.dob)],
            ["Admission date", fmtDate(s.admissionDate)],
            ["Fees start from", s.feeStart ? periodLong(s.feeStart) : ""],
            ["Father / guardian", s.fatherName],
            ["Mother name", s.motherName],
            ["Family code", s.familyCode],
            ["Phone", s.phone],
            ["Second phone", s.phone2],
            ["Email", s.email],
          ]}
        />
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-ink-100 pt-4">
          <KeyValue
            columns={1}
            items={[
              ["Address", s.address],
              ["Notes", s.notes ? <span className="whitespace-pre-wrap">{s.notes}</span> : ""],
            ]}
          />
        </div>
      </Card>

      <div className="space-y-5">
        <MonthlyFeesCard student={s} heads={heads} fees={fees} classFees={classFees} canEdit={canEdit} onEdit={onEditFee} />

        <Card title="Concessions" padded={false}>
          {concessions.length === 0 ? (
            <p className="px-5 py-4 text-sm text-ink-500">No concessions. This student pays their full monthly fee.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {concessions.map((c) => (
                <li key={c.feeHeadId} className="px-5 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-medium text-ink-800">{headName(c.feeHeadId)}</span>
                    <Badge tone="green">{concessionText(c.kind, c.value)}</Badge>
                  </div>
                  {c.reason && <p className="mt-0.5 text-xs text-ink-500">{c.reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Brothers and sisters" padded={false}>
          {siblings.length === 0 ? (
            <p className="px-5 py-4 text-sm text-ink-500">
              {s.familyCode ? "No other students with the same family code." : "Add a family code under Edit to link brothers and sisters."}
            </p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {siblings.map((sib) => (
                <li key={sib.id}>
                  <button
                    type="button"
                    onClick={() => go("student", { id: sib.id })}
                    className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-ink-50"
                  >
                    <Avatar name={sib.name} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink-800">{sib.name}</span>
                      <span className="block text-xs text-ink-500">
                        {classLabel(sib.className, sib.section) || "No class"}
                        {sib.status !== "active" && `, ${(STATUS_LABELS[sib.status] ?? sib.status).toLowerCase()}`}
                      </span>
                    </span>
                    <span className="num text-right text-sm">
                      <BalanceText balance={sib.balance} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {siblings.length > 0 && (
            <p className="flex items-center gap-1.5 border-t border-ink-100 px-5 py-2.5 text-xs text-ink-500">
              <Users size={14} />
              Family code {s.familyCode}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- extra charge

function ExtraChargeModal({
  open,
  student,
  classText,
  heads,
  onClose,
}: {
  open: boolean;
  student: Student;
  classText: string;
  heads: FeeHead[];
  onClose: () => void;
}) {
  const { bumpData } = useApp();
  const toast = useToast();
  const [step, setStep] = useState<"form" | "review">("form");
  const [feeHeadId, setFeeHeadId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [billNow, setBillNow] = useState(false);
  const [dueDate, setDueDate] = useState(() => addDays(today(), 7));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Start fresh each time the window opens.
  useLayoutEffect(() => {
    if (!open) return;
    setStep("form");
    setFeeHeadId("");
    setDescription("");
    setAmount("");
    setBillNow(false);
    setDueDate(addDays(today(), 7));
    setBusy(false);
    setErr(null);
  }, [open]);

  const activeHeads = heads.filter((h) => h.active).sort((x, y) => x.sortOrder - y.sortOrder);
  const head = activeHeads.find((h) => h.id === feeHeadId);
  const minor = toMinor(amount);

  const review = () => {
    setErr(null);
    if (!description.trim()) return setErr("Please choose a fee or type what the charge is for.");
    if (!amount.trim() || Number.isNaN(minor) || minor <= 0) return setErr("Please enter an amount greater than zero.");
    if (billNow && !dueDate) return setErr("Please choose a due date for the new fee voucher.");
    setStep("review");
  };

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.addCharges({
        studentIds: [student.id],
        feeHeadId,
        description: description.trim(),
        amount: minor,
        billNow,
        dueDate: billNow ? dueDate : "",
      });
      toast.success(
        billNow ? "Extra charge added and a new fee voucher was made. You can print it from the Fee vouchers tab." : "Extra charge added. It will be on the next fee voucher.",
      );
      bumpData();
      onClose();
    } catch (e) {
      setErr(errorText(e));
      setStep("form");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissable={!busy}
      title={step === "form" ? "Add extra charge" : "Please check before adding"}
      subtitle={`${student.name}, ${classText}`}
      footer={
        step === "form" ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={review}>
              Review
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setStep("form")} disabled={busy}>
              Back
            </Button>
            <Button variant="primary" loading={busy} onClick={() => void submit()}>
              Add charge
            </Button>
          </>
        )
      }
    >
      {step === "form" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Fee" hint="Optional. Choose one, or just type a description.">
              <Select
                value={feeHeadId}
                onChange={(e) => {
                  const next = activeHeads.find((h) => h.id === e.target.value);
                  // Fill the description from the fee name, unless the user typed their own.
                  if (!description.trim() || description === head?.name) setDescription(next?.name ?? "");
                  setFeeHeadId(e.target.value);
                }}
              >
                <option value="">No fee chosen</option>
                {activeHeads.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Amount" required>
              <MoneyInput value={amount} onChange={setAmount} />
            </Field>
            <Field label="Description" required className="col-span-2" hint="This is printed on the fee voucher.">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="For example: Annual sports fund" />
            </Field>
          </div>

          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-700">How should it be billed?</p>
            <div className="grid grid-cols-2 gap-2.5">
              <ChoiceCard
                active={!billNow}
                icon={CalendarClock}
                title="Add to the next monthly voucher"
                text="It is added when next month's fee vouchers are made."
                onClick={() => setBillNow(false)}
              />
              <ChoiceCard
                active={billNow}
                icon={FilePlus}
                title="Make a separate voucher now"
                text="A new fee voucher is made today for this charge only."
                onClick={() => setBillNow(true)}
              />
            </div>
          </div>

          {billNow && (
            <div className="grid grid-cols-2 gap-4">
              <Field label="Due date" required>
                <Input type="date" value={dueDate} min={today()} onChange={(e) => setDueDate(e.target.value)} />
              </Field>
            </div>
          )}

          {err && <Notice tone="error">{err}</Notice>}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-ink-200 p-4">
            <KeyValue
              columns={2}
              items={[
                ["Student", `${student.name} (admission no. ${student.admissionNo || "not set"})`],
                ["Class", classText],
                ["Charge", description.trim()],
                ["Amount", <span className="num text-base font-semibold text-ink-900">{money(minor)}</span>],
                ["Billed on", billNow ? "A separate fee voucher made today" : "The next monthly fee voucher"],
                ...(billNow ? ([["Due date", fmtDate(dueDate)]] as [string, string][]) : []),
              ]}
            />
          </div>
          <Notice tone="info">
            {billNow
              ? "The amount will be added to the student's still due right away."
              : "Until the next fee vouchers are made, this shows under extra charges waiting, and you can still remove it."}
          </Notice>
          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}
    </Modal>
  );
}
