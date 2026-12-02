// Payments: every receipt in a date range, with totals, reprinting and cancelling receipts.
import { useState } from "react";
import { Ban, Banknote, FileSpreadsheet, ImagePlus, Landmark, Paperclip, Printer, Receipt, Wallet } from "lucide-react";
import { api, errorText, type PaymentRow } from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { useDocPrinters } from "../lib/docs";
import { useReportTools } from "../lib/tools";
import { firstOfMonth, fmtDate, lastOfMonth, major, methodLabel, money, PAYMENT_METHODS } from "../lib/format";
import { AttachProofModal } from "../components/PaymentProof";
import { ProofViewer } from "../components/ProofViewer";
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  IconButton,
  Input,
  Notice,
  PageHeader,
  SearchBox,
  Select,
  StatCard,
  Switch,
  Toolbar,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

export function PaymentsPage() {
  const { can, go, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { printReceipt } = useDocPrinters();
  const { exportExcel, printReport } = useReportTools();

  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(lastOfMonth());
  const [method, setMethod] = useState("");
  const [userId, setUserId] = useState("");
  const [classId, setClassId] = useState("");
  const [search, setSearch] = useState("");
  const [showCancelled, setShowCancelled] = useState(false);
  const [viewing, setViewing] = useState<PaymentRow | null>(null);
  const [attaching, setAttaching] = useState<PaymentRow | null>(null);
  const dSearch = useDebounced(search);

  const classes = useLoad(() => api.listClasses(), []);
  const users = useLoad(() => api.listUserNames(), []);
  const list = useLoad(
    () => api.listPayments({ from, to, method, userId, classId, search: dSearch.trim(), includeVoided: showCancelled }),
    [from, to, method, userId, classId, dSearch, showCancelled],
  );
  const rows = list.data ?? [];
  const valid = rows.filter((r) => !r.voided);
  const cancelledCount = rows.length - valid.length;
  const total = valid.reduce((t, r) => t + r.amount, 0);
  const cash = valid.filter((r) => r.method === "cash").reduce((t, r) => t + r.amount, 0);

  const userName = users.data?.find((u) => u.id === userId)?.fullName ?? "";
  const className = classes.data?.find((c) => c.id === classId)?.name ?? "";
  const rangeText = from || to ? `${from ? fmtDate(from) : "The beginning"} to ${to ? fmtDate(to) : "today"}` : "All dates";
  const filterText = [
    rangeText,
    method && methodLabel(method),
    userName && `received by ${userName}`,
    className,
    dSearch.trim() && `matching "${dSearch.trim()}"`,
  ]
    .filter(Boolean)
    .join(", ");

  const cancel = async (r: PaymentRow) => {
    const reason = await dialogs.ask({
      title: "Cancel this receipt?",
      message: (
        <>
          Receipt <b>{r.receiptNo}</b> for <b>{r.studentName}</b>, {money(r.amount)}, will be cancelled. This amount will be added back to what the
          student owes. The receipt stays in the list, marked as cancelled.
        </>
      ),
      label: "Reason",
      placeholder: "e.g. Entered twice by mistake",
      confirmLabel: "Cancel receipt",
      cancelLabel: "Keep receipt",
      tone: "danger",
      required: true,
    });
    if (!reason) return;
    try {
      await api.voidPayment(r.id, reason);
      toast.success(`Receipt ${r.receiptNo} cancelled.`);
      bumpData();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const classText = (r: PaymentRow) => [r.className, r.section].filter(Boolean).join(" ");
  const paidByText = (r: PaymentRow) => [methodLabel(r.method), r.bankLabel, r.reference].filter(Boolean).join(", ");

  const exportRows = () =>
    exportExcel({
      fileName: "Fee payments",
      title: "Fee payments",
      subtitle: filterText,
      columns: [
        "Receipt no.",
        "Date",
        "Student",
        "Admission no.",
        "Father / guardian",
        "Class",
        "Paid by",
        "Paid into",
        "Cheque / transaction no.",
        "Screenshot",
        "Received by",
        "Amount",
        "Cancelled",
        "Reason for cancelling",
        "Note",
      ],
      rows: rows.map((r) => [
        r.receiptNo,
        fmtDate(r.date),
        r.studentName,
        r.admissionNo,
        r.fatherName,
        classText(r),
        methodLabel(r.method),
        r.bankLabel,
        r.reference,
        r.hasProof ? "Yes" : "",
        r.receivedByName,
        major(r.amount),
        r.voided ? "Yes" : "",
        r.voidReason,
        r.note,
      ]),
    });

  const printList = () =>
    printReport({
      title: "Fee payments",
      subtitle: filterText,
      columns: [
        { header: "Receipt no." },
        { header: "Date" },
        { header: "Student" },
        { header: "Admission no." },
        { header: "Class" },
        { header: "Paid by" },
        { header: "Received by" },
        { header: "Amount", align: "right" },
      ],
      rows: rows.map((r) => [
        r.voided ? `${r.receiptNo} (cancelled)` : r.receiptNo,
        fmtDate(r.date),
        r.studentName,
        r.admissionNo,
        classText(r),
        paidByText(r),
        r.receivedByName,
        r.voided ? <s>{money(r.amount)}</s> : money(r.amount),
      ]),
      totals: [`Total, ${plural(valid.length, "receipt")}`, "", "", "", "", "", "", money(total)],
      summary: [
        ["Total received", money(total)],
        ["Receipts", String(valid.length)],
        ["Cash", money(cash)],
      ],
    });

  const columns: Column<PaymentRow>[] = [
    {
      key: "receipt",
      header: "Receipt no.",
      sortValue: (r) => r.receiptNo,
      cell: (r) => <span className="font-medium whitespace-nowrap text-ink-900">{r.receiptNo}</span>,
    },
    { key: "date", header: "Date", sortValue: (r) => r.date, cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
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
    { key: "class", header: "Class", sortValue: (r) => classText(r), cell: (r) => classText(r) },
    {
      key: "method",
      header: "Paid by",
      sortValue: (r) => methodLabel(r.method),
      cell: (r) => (
        <div className="flex items-start gap-1.5">
          <div className="min-w-0">
            <p>{methodLabel(r.method)}</p>
            {r.bankLabel && <p className="text-xs text-ink-500">{r.bankLabel}</p>}
            {r.reference && <p className="text-xs text-ink-500">{r.reference}</p>}
          </div>
          {r.hasProof && (
            <button
              type="button"
              title="See the screenshot"
              aria-label={`See screenshot for receipt ${r.receiptNo}`}
              onClick={(e) => {
                e.stopPropagation();
                setViewing(r);
              }}
              className="-mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-emerald-600 hover:bg-emerald-50"
            >
              <Paperclip size={16} />
            </button>
          )}
        </div>
      ),
    },
    { key: "by", header: "Received by", sortValue: (r) => r.receivedByName, cell: (r) => r.receivedByName },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      sortValue: (r) => r.amount,
      cell: (r) => <span className={r.voided ? "text-ink-400 line-through" : "font-medium text-ink-900"}>{money(r.amount)}</span>,
    },
    {
      key: "status",
      header: "",
      cell: (r) =>
        r.voided ? (
          <span title={r.voidReason ? `Reason: ${r.voidReason}` : undefined}>
            <Badge tone="red">Cancelled</Badge>
          </span>
        ) : null,
    },
    {
      key: "actions",
      header: "",
      align: "right",
      width: can("admin") ? "124px" : can("accountant") ? "88px" : "52px",
      cell: (r) => (
        <div className="flex justify-end gap-0.5">
          {can("accountant") && !r.voided && !r.hasProof && (
            <IconButton icon={ImagePlus} label={`Attach screenshot to receipt ${r.receiptNo}`} onClick={() => setAttaching(r)} />
          )}
          <IconButton icon={Printer} label={`Print receipt ${r.receiptNo}`} onClick={() => void printReceipt(r.id)} />
          {can("admin") && !r.voided && <IconButton icon={Ban} label={`Cancel receipt ${r.receiptNo}`} tone="danger" onClick={() => void cancel(r)} />}
        </div>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Payments"
        subtitle={filterText}
        actions={
          <>
            <Button icon={Printer} disabled={!rows.length} onClick={printList}>
              Print list
            </Button>
            <Button icon={FileSpreadsheet} disabled={!rows.length} onClick={() => void exportRows()}>
              Export to Excel
            </Button>
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Total received" value={money(total)} icon={Wallet} tone="green" hint={rangeText} />
        <StatCard label="Receipts" value={valid.length} icon={Receipt} hint={cancelledCount ? `${cancelledCount} cancelled not counted` : undefined} />
        <StatCard label="Cash" value={money(cash)} icon={Banknote} tone="amber" />
        <StatCard label="Bank, online and other" value={money(total - cash)} icon={Landmark} />
      </div>

      <Toolbar>
        <Field label="From">
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-[160px]" />
        </Field>
        <Field label="To">
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-[160px]" />
        </Field>
        <Field label="Paid by" className="w-[160px]">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">All</option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Received by" className="w-[170px]">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Anyone</option>
            {(users.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName || u.username}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Class" className="w-[150px]">
          <Select value={classId} onChange={(e) => setClassId(e.target.value)}>
            <option value="">All classes</option>
            {(classes.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <SearchBox value={search} onChange={setSearch} placeholder="Student, admission no. or receipt no." className="min-w-[220px] flex-1" />
      </Toolbar>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-sm">
          <Switch checked={showCancelled} onChange={setShowCancelled} label="Show cancelled receipts" />
        </div>
        {from && to && from > to && <p className="text-sm text-amber-700">The "From" date is after the "To" date.</p>}
      </div>

      {list.error && (
        <div className="mb-4">
          <Notice tone="error">{list.error}</Notice>
        </div>
      )}

      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          loading={list.loading && !list.data}
          onRowClick={(r) => go("student", { id: r.studentId })}
          rowClassName={(r) => (r.voided ? "opacity-60" : undefined)}
          maxHeight="max(380px, calc(100vh - 420px))"
          empty={<EmptyState icon={Receipt} title="No payments found" text="Try a different date range or clear the filters." />}
          footer={
            <>
              <FootCell colSpan={6}>
                Total of {plural(valid.length, "receipt")}
                {cancelledCount > 0 && <span className="ml-1 font-normal text-ink-500">(cancelled receipts not counted)</span>}
              </FootCell>
              <FootCell align="right">{money(total)}</FootCell>
              <FootCell colSpan={2} />
            </>
          }
        />
      </Card>

      <ProofViewer open={!!viewing} onClose={() => setViewing(null)} paymentId={viewing?.id ?? ""} receiptNo={viewing?.receiptNo} />
      <AttachProofModal payment={attaching} onClose={() => setAttaching(null)} />
    </div>
  );
}
