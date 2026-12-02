// Collect fee: the screen the accountant uses all day. Find the student, check what is due,
// receive the money, review, save and print the receipt.
import { useState, type ReactNode } from "react";
import { ArrowRight, Check, CheckCircle2, ChevronRight, Printer, Receipt, Search, Wallet } from "lucide-react";
import { api, errorText, type CollectInfo, type InvoiceRow } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { useDocPrinters } from "../lib/docs";
import { fmtDate, methodLabel, minorToInput, money, PAYMENT_METHODS, STATUS_LABELS, today, toMinor } from "../lib/format";
import { StudentPicker } from "../components/StudentPicker";
import { BankAccountCards, bankAccountText } from "../components/BankPayment";
import { ProofDropZone, toProofInput, type PreparedProof } from "../components/PaymentProof";
import {
  Avatar,
  Badge,
  Button,
  Card,
  cn,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  IconButton,
  Input,
  LoadingBlock,
  Modal,
  MoneyInput,
  Notice,
  PageHeader,
  Select,
  useToast,
  type Column,
} from "../components/ui";

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;
const isBad = (n: number) => Number.isNaN(n) || n < 0;

interface Saved {
  paymentId: string | null;
  receiptNo: string;
  amount: number;
  discount: number;
  /** Positive = still due after saving, negative = paid in advance. */
  remaining: number;
}

export function CollectPage() {
  const { route, go } = useApp();
  const studentId = route.id;
  return (
    <div>
      <PageHeader
        title="Collect fee"
        subtitle={studentId ? "Check what is due, enter the amount received and save." : "Find the student who is paying."}
        actions={
          studentId ? (
            <Button variant="ghost" icon={Search} onClick={() => go("collect")}>
              Choose another student
            </Button>
          ) : undefined
        }
      />
      {studentId ? <CollectFor studentId={studentId} /> : <ChooseStudent />}
    </div>
  );
}

// ---------------------------------------------------------------- choose a student

function ChooseStudent() {
  const { go, can } = useApp();
  return (
    <div className="mx-auto max-w-2xl pt-4">
      {!can("accountant") && (
        <div className="mb-4">
          <Notice tone="info">You can look up what a student owes here. Only accountants can receive payments.</Notice>
        </div>
      )}
      <Card>
        <div className="mb-5 flex items-start gap-4">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <Wallet size={20} />
          </span>
          <div>
            <p className="text-[15px] font-semibold text-ink-900">Which student is paying?</p>
            <p className="mt-0.5 text-sm text-ink-500">Type the student's name, father's name, admission no. or phone number.</p>
          </div>
        </div>
        <div className="[&_input]:h-12 [&_input]:text-[15px]">
          <StudentPicker autoFocus onPick={(s) => go("collect", { id: s.id })} />
        </div>
        <p className="mt-3 text-xs text-ink-500">Tip: use the arrow keys to move through the list and press Enter to choose.</p>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- one student

function CollectFor({ studentId }: { studentId: string }) {
  const { can } = useApp();
  const { data: info, error } = useLoad(() => api.collectInfo(studentId), [studentId]);
  const [saved, setSaved] = useState<Saved | null>(null);

  if (!info) {
    return error ? (
      <Notice tone="error" title="Could not open this student">
        {error}
      </Notice>
    ) : (
      <LoadingBlock />
    );
  }

  return (
    <div className="space-y-4">
      {error && <Notice tone="warning">{error}</Notice>}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-6">
          <StudentCard info={info} />
          <OpenVouchers rows={info.openInvoices} />
          <PreviousPayments info={info} />
        </div>
        <div>
          {saved ? (
            <SavedPanel saved={saved} studentName={info.student.name} />
          ) : can("accountant") ? (
            <ReceiveForm info={info} onSaved={setSaved} />
          ) : (
            <Notice tone="info" title="View only">
              You can see this student's fee here. Only accountants can receive payments.
            </Notice>
          )}
        </div>
      </div>
    </div>
  );
}

function StudentCard({ info }: { info: CollectInfo }) {
  const { go } = useApp();
  const s = info.student;
  const classText = [info.className, s.section].filter(Boolean).join(" ");
  return (
    <Card>
      <div className="flex items-start gap-4">
        <Avatar name={s.name} size={52} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-ink-900">{s.name}</h2>
            {s.status !== "active" && <Badge tone="amber">{STATUS_LABELS[s.status] ?? s.status}</Badge>}
          </div>
          <p className="mt-0.5 text-sm text-ink-500">Father / guardian: {s.fatherName || "Not added"}</p>
        </div>
        <Button variant="ghost" size="sm" iconRight={ChevronRight} onClick={() => go("student", { id: s.id })}>
          Open profile
        </Button>
      </div>
      <dl className="mt-5 grid grid-cols-3 gap-4">
        <Info label="Admission no." value={s.admissionNo} />
        <Info label="Class and section" value={classText} />
        <Info label="Phone" value={s.phone} />
      </dl>
      <div className="mt-5 grid grid-cols-3 gap-3 rounded-xl bg-ink-50 p-4">
        <Total label="Total fee charged" value={money(info.billed)} />
        <Total label="Total paid" value={money(info.paid)} />
        {info.balance >= 0 ? (
          <Total label="Still due" value={money(info.balance)} tone={info.balance > 0 ? "due" : undefined} />
        ) : (
          <Total label="Paid in advance" value={money(-info.balance)} tone="advance" />
        )}
      </div>
    </Card>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="selectable mt-0.5 text-sm text-ink-800">{value || <span className="text-ink-300">Not added</span>}</dd>
    </div>
  );
}

function Total({ label, value, tone }: { label: string; value: string; tone?: "due" | "advance" }) {
  return (
    <div>
      <p className="text-xs text-ink-500">{label}</p>
      <p className={cn("num mt-0.5 text-[17px] font-semibold", tone === "due" ? "text-brand-700" : tone === "advance" ? "text-emerald-700" : "text-ink-900")}>
        {value}
      </p>
    </div>
  );
}

function OpenVouchers({ rows }: { rows: InvoiceRow[] }) {
  const columns: Column<InvoiceRow>[] = [
    { key: "month", header: "Month", cell: (r) => <span className="font-medium text-ink-900">{r.periodLabel}</span> },
    { key: "number", header: "Voucher no.", cell: (r) => r.number },
    { key: "total", header: "Total", align: "right", cell: (r) => money(r.total) },
    { key: "paid", header: "Paid", align: "right", cell: (r) => money(r.paid) },
    { key: "due", header: "Still due", align: "right", cell: (r) => <span className="font-medium text-ink-900">{money(r.balance)}</span> },
    {
      key: "dueDate",
      header: "Due date",
      cell: (r) => (
        <span className="inline-flex items-center gap-2">
          {fmtDate(r.dueDate)}
          {r.overdue && <Badge tone="red">Overdue</Badge>}
        </span>
      ),
    },
  ];
  const sum = (f: (r: InvoiceRow) => number) => rows.reduce((t, r) => t + f(r), 0);
  return (
    <Card title="Unpaid fee vouchers" subtitle={rows.length ? `${plural(rows.length, "voucher")} not fully paid` : undefined} padded={false}>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        empty={<EmptyState icon={CheckCircle2} title="All fee vouchers are paid" text="This student has no unpaid fee vouchers." />}
        footer={
          rows.length > 1 ? (
            <>
              <FootCell colSpan={2}>Total</FootCell>
              <FootCell align="right">{money(sum((r) => r.total))}</FootCell>
              <FootCell align="right">{money(sum((r) => r.paid))}</FootCell>
              <FootCell align="right">{money(sum((r) => r.balance))}</FootCell>
              <FootCell />
            </>
          ) : undefined
        }
      />
    </Card>
  );
}

function PreviousPayments({ info }: { info: CollectInfo }) {
  const { printReceipt } = useDocPrinters();
  return (
    <Card title="Previous payments" padded={false}>
      {info.recentPayments.length === 0 ? (
        <p className="px-5 py-6 text-center text-sm text-ink-500">No payments received yet.</p>
      ) : (
        <ul>
          {info.recentPayments.map((p) => (
            <li key={p.id} className="flex items-center gap-4 border-b border-ink-100 px-5 py-2.5 last:border-0">
              <Receipt size={16} className="shrink-0 text-ink-400" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink-800">Receipt {p.receiptNo}</p>
                <p className="text-xs text-ink-500">
                  {fmtDate(p.date)}, {methodLabel(p.method)}
                  {p.receivedByName && `, received by ${p.receivedByName}`}
                </p>
              </div>
              <span className="num text-sm font-medium text-ink-900">{money(p.amount)}</span>
              <IconButton icon={Printer} label="Print this receipt again" onClick={() => void printReceipt(p.id)} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- receive payment

function ReceiveForm({ info, onSaved }: { info: CollectInfo; onSaved: (s: Saved) => void }) {
  const toast = useToast();
  const { bumpData } = useApp();
  const s = info.student;
  const hasFineLines = info.fineLines.length > 0;
  const nothingDue = info.balance <= 0;
  const startAmount = nothingDue ? 0 : Math.max(0, info.balance + info.suggestedFine);

  const [amount, setAmount] = useState(startAmount > 0 ? minorToInput(startAmount) : "");
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [showFine, setShowFine] = useState(hasFineLines);
  const [fine, setFine] = useState(info.suggestedFine > 0 ? minorToInput(info.suggestedFine) : "");
  const [showDiscount, setShowDiscount] = useState(false);
  const [discount, setDiscount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [note, setNote] = useState("");
  const [bankAccountId, setBankAccountId] = useState<string | null>(null);
  const [proof, setProof] = useState<PreparedProof | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const accounts = useLoad(() => api.listBankAccounts(s.campusId), [s.campusId]);
  const activeAccounts = (accounts.data ?? []).filter((a) => a.active);
  const toBank = method === "bank" || method === "online";
  // With a single school account it is chosen for you; "" = another account.
  const accountId = bankAccountId ?? (activeAccounts.length === 1 ? activeAccounts[0]!.id : null);
  const chosenAccount = activeAccounts.find((a) => a.id === accountId);
  const paidIntoText = chosenAccount ? bankAccountText(chosenAccount) : accountId === "" ? "Other account" : "Not chosen";

  const amountM = toMinor(amount);
  const fineM = showFine ? toMinor(fine) : 0;
  const discountM = showDiscount ? toMinor(discount) : 0;
  const ok = (n: number) => (isBad(n) ? 0 : n);
  const dueNow = info.balance + ok(fineM) - ok(discountM);
  const remaining = dueNow - ok(amountM);
  const oldest = info.openInvoices[0];
  const fineWaived = hasFineLines && ok(fineM) === 0;

  const fill = (minor: number) => {
    setAmount(minorToInput(Math.max(0, minor)));
    setFormError(null);
  };

  const validate = (): string | null => {
    if (isBad(amountM)) return "Please enter the amount received as a number, for example 5500.";
    if (showFine && isBad(fineM)) return "Please enter the late fine as a number.";
    if (showDiscount && isBad(discountM)) return "Please enter the discount as a number.";
    if (discountM > 0 && !discountReason.trim()) return "Please write the reason for the discount.";
    if (discountM > 0 && discountM > info.balance + ok(fineM)) return "The discount cannot be more than what is due.";
    if (amountM === 0 && discountM === 0) return "Please enter the amount received.";
    if (!date) return "Please choose the date the money was received.";
    if (date > today()) return "The payment date cannot be in the future.";
    return null;
  };

  const review = () => {
    const problem = validate();
    setFormError(problem);
    if (problem) return;
    setSaveError(null);
    setReviewing(true);
  };

  const save = async () => {
    setBusy(true);
    setSaveError(null);
    try {
      const id = await api.collectPayment({
        studentId: s.id,
        amount: amountM,
        date,
        method,
        reference: method === "cash" ? "" : reference.trim(),
        note: note.trim(),
        discount: discountM,
        discountReason: discountM > 0 ? discountReason.trim() : "",
        fine: fineM,
        fineInvoiceIds: info.fineLines.map((f) => f.invoiceId),
        bankAccountId: toBank && accountId ? accountId : undefined,
        proof: toBank && proof && amountM > 0 ? toProofInput(proof) : undefined,
      });
      let receiptNo = "";
      if (id) {
        try {
          receiptNo = (await api.receiptDoc(id)).payment.receiptNo;
        } catch {
          // The number is still printed on the receipt itself.
        }
      }
      toast.success(id ? (receiptNo ? `Payment saved. Receipt ${receiptNo}.` : "Payment saved.") : "Discount saved.");
      setReviewing(false);
      onSaved({ paymentId: id, receiptNo, amount: amountM, discount: discountM, remaining });
      bumpData();
    } catch (e) {
      const text = errorText(e);
      setSaveError(text);
      toast.error(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Receive payment">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          review();
        }}
      >
        {nothingDue && <Notice tone="info">Nothing is due. Money received now is kept as advance.</Notice>}

        <div>
          <Field label="Amount received" required>
            <MoneyInput
              large
              autoFocus
              value={amount}
              onChange={(v) => {
                setAmount(v);
                setFormError(null);
              }}
            />
          </Field>
          {!nothingDue && (
            <div className="mt-2 flex flex-wrap gap-2">
              <QuickFill onClick={() => fill(dueNow)} label="Everything due" amount={Math.max(0, dueNow)} />
              {oldest && info.openInvoices.length > 1 && (
                <QuickFill
                  onClick={() => fill(Math.min(dueNow, oldest.balance + ok(fineM) - ok(discountM)))}
                  label={`Oldest month only, ${oldest.periodLabel}`}
                  amount={Math.max(0, Math.min(dueNow, oldest.balance + ok(fineM) - ok(discountM)))}
                />
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Date">
            <Input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Paid by">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {method !== "cash" && (
          <Field label="Cheque / transaction no." hint="Optional. Helps to match the payment with the bank statement.">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 00123456" />
          </Field>
        )}

        {toBank && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">Paid into</p>
            {activeAccounts.length > 0 ? (
              <BankAccountCards accounts={activeAccounts} value={accountId} onChange={setBankAccountId} columns={1} />
            ) : (
              <p className="text-xs text-ink-500">
                No school bank accounts have been added yet. An administrator can add them in Settings, Campuses.
              </p>
            )}
          </div>
        )}

        {toBank && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">Screenshot from the parent</p>
            <ProofDropZone value={proof} onChange={setProof} name="payment screenshot" />
            <p className="mt-1.5 text-xs text-ink-500">Optional, but it is best to keep it with the payment.</p>
          </div>
        )}

        {showFine ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-ink-700">Late fine</span>
              {hasFineLines ? (
                fineWaived ? (
                  <LinkButton onClick={() => setFine(minorToInput(info.suggestedFine))}>Charge the fine</LinkButton>
                ) : (
                  <LinkButton onClick={() => setFine("0")}>Waive fine</LinkButton>
                )
              ) : (
                <LinkButton
                  onClick={() => {
                    setShowFine(false);
                    setFine("");
                  }}
                >
                  Remove
                </LinkButton>
              )}
            </div>
            {hasFineLines && (
              <ul className="mb-2.5 space-y-1 text-xs text-ink-600">
                {info.fineLines.map((f) => (
                  <li key={f.invoiceId} className="flex justify-between gap-3">
                    <span>
                      {f.periodLabel}, {plural(f.daysLate, "day")} late
                    </span>
                    <span className="num">{money(f.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            <MoneyInput value={fine} onChange={setFine} />
            {fineWaived && <p className="mt-1.5 text-xs text-ink-500">The fine is waived and will not be asked for again.</p>}
          </div>
        ) : null}

        {showDiscount && (
          <div className="space-y-3 rounded-xl border border-ink-200 bg-ink-50/60 p-3.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] font-medium text-ink-700">Discount</span>
              <LinkButton
                onClick={() => {
                  setShowDiscount(false);
                  setDiscount("");
                  setDiscountReason("");
                }}
              >
                Remove
              </LinkButton>
            </div>
            <MoneyInput value={discount} onChange={setDiscount} />
            <Field label="Reason" required>
              <Input value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} placeholder="e.g. Approved by the principal" />
            </Field>
          </div>
        )}

        {(!showFine || !showDiscount) && (
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {!showFine && <LinkButton onClick={() => setShowFine(true)}>Add a late fine</LinkButton>}
            {!showDiscount && <LinkButton onClick={() => setShowDiscount(true)}>Give a discount</LinkButton>}
          </div>
        )}

        <Field label="Note">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </Field>

        <div className="space-y-2 rounded-xl bg-ink-50 p-4 text-sm">
          {dueNow >= 0 ? <SumRow label="Due now" value={money(dueNow)} /> : <SumRow label="Already paid in advance" value={money(-dueNow)} />}
          <SumRow label="Receiving" value={money(ok(amountM))} />
          <div className="border-t border-ink-200 pt-2">
            {remaining > 0 ? (
              <SumRow label="Will remain" value={money(remaining)} strong tone="due" />
            ) : remaining < 0 ? (
              <SumRow label="Paid in advance" value={money(-remaining)} strong tone="advance" />
            ) : (
              <SumRow label="Will remain" value="Nothing, fully paid" strong tone="advance" />
            )}
          </div>
        </div>

        {formError && <Notice tone="error">{formError}</Notice>}

        <Button type="submit" variant="primary" size="lg" className="w-full" iconRight={ArrowRight}>
          Review and save
        </Button>
      </form>

      <Modal
        open={reviewing}
        onClose={() => !busy && setReviewing(false)}
        title="Please check before saving"
        subtitle="Make sure the amount matches the money in your hand."
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setReviewing(false)}>
              Go back and change
            </Button>
            <Button variant="primary" icon={Check} loading={busy} onClick={() => void save()}>
              {amountM > 0 ? "Save payment" : "Save discount"}
            </Button>
          </>
        }
      >
        <div className="mb-4 flex items-center gap-3">
          <Avatar name={s.name} size={40} />
          <div className="min-w-0">
            <p className="font-medium text-ink-900">{s.name}</p>
            <p className="text-xs text-ink-500">
              Adm. {s.admissionNo}
              {info.className && `, ${[info.className, s.section].filter(Boolean).join(" ")}`}
            </p>
          </div>
        </div>
        <div className="mb-4 rounded-xl border border-ink-200 px-4 py-3 text-center">
          <p className="text-xs text-ink-500">Amount received</p>
          <p className="num mt-0.5 text-2xl font-semibold text-ink-900">{money(ok(amountM))}</p>
        </div>
        <dl className="space-y-2 text-sm">
          <ReviewRow label="Date" value={fmtDate(date)} />
          <ReviewRow label="Paid by" value={method !== "cash" && reference.trim() ? `${methodLabel(method)}, ${reference.trim()}` : methodLabel(method)} />
          {toBank && activeAccounts.length > 0 && <ReviewRow label="Paid into" value={paidIntoText} />}
          {toBank && amountM > 0 && <ReviewRow label="Screenshot" value={proof ? proof.fileName : "Not attached"} />}
          {(showFine || hasFineLines) && <ReviewRow label="Late fine" value={fineWaived ? "Waived" : money(ok(fineM))} />}
          {discountM > 0 && <ReviewRow label="Discount" value={`${money(discountM)} (${discountReason.trim()})`} />}
          {note.trim() && <ReviewRow label="Note" value={note.trim()} />}
          <div className="border-t border-ink-100 pt-2">
            {remaining > 0 ? (
              <ReviewRow label="Still due after this" value={money(remaining)} strong />
            ) : remaining < 0 ? (
              <ReviewRow label="Paid in advance after this" value={money(-remaining)} strong />
            ) : (
              <ReviewRow label="Still due after this" value="Nothing, fully paid" strong />
            )}
          </div>
        </dl>
        {amountM === 0 && <p className="mt-3 text-xs text-ink-500">No money is being received, so no receipt will be made.</p>}
        {saveError && (
          <div className="mt-4">
            <Notice tone="error">{saveError}</Notice>
          </div>
        )}
      </Modal>
    </Card>
  );
}

function QuickFill({ label, amount, onClick }: { label: string; amount: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-2 rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-[13px] text-ink-700 transition-colors hover:border-brand-300 hover:bg-brand-50/50"
    >
      {label}
      <span className="num font-medium text-ink-900">{money(amount)}</span>
    </button>
  );
}

function LinkButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="text-[13px] font-medium text-brand-700 hover:underline">
      {children}
    </button>
  );
}

function SumRow({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "due" | "advance" }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={strong ? "font-medium text-ink-800" : "text-ink-600"}>{label}</span>
      <span
        className={cn(
          "num",
          strong ? "text-[15px] font-semibold" : "font-medium",
          tone === "due" ? "text-brand-700" : tone === "advance" ? "text-emerald-700" : "text-ink-900",
        )}
      >
        {value}
      </span>
    </div>
  );
}

function ReviewRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-500">{label}</dt>
      <dd className={cn("text-right", strong ? "font-semibold text-ink-900" : "text-ink-800")}>{value}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- after saving

function SavedPanel({ saved, studentName }: { saved: Saved; studentName: string }) {
  const { go } = useApp();
  const { printReceipt } = useDocPrinters();
  const paymentId = saved.paymentId;
  return (
    <Card>
      <div className="py-4 text-center">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
          <CheckCircle2 size={28} />
        </span>
        <h2 className="mt-3 text-lg font-semibold text-ink-900">{paymentId ? "Payment saved" : "Discount saved"}</h2>
        {paymentId ? (
          <>
            {saved.receiptNo && (
              <p className="mt-1 text-sm text-ink-500">
                Receipt no. <span className="font-semibold text-ink-900">{saved.receiptNo}</span>
              </p>
            )}
            <p className="num mt-4 text-3xl font-semibold tracking-tight text-ink-900">{money(saved.amount)}</p>
            <p className="mt-1 text-sm text-ink-500">received from {studentName}</p>
          </>
        ) : (
          <p className="mt-1 text-sm text-ink-500">
            A discount of {money(saved.discount)} was given to {studentName}. No money was received, so there is no receipt.
          </p>
        )}
        <p className="mt-4 text-sm">
          {saved.remaining > 0 ? (
            <span className="text-ink-600">
              Still due: <span className="num font-semibold text-brand-700">{money(saved.remaining)}</span>
            </span>
          ) : saved.remaining < 0 ? (
            <span className="text-ink-600">
              Paid in advance: <span className="num font-semibold text-emerald-700">{money(-saved.remaining)}</span>
            </span>
          ) : (
            <span className="font-medium text-emerald-700">Nothing is due now.</span>
          )}
        </p>
        <div className="mt-6 flex flex-col gap-2">
          {paymentId && (
            <Button variant="primary" size="lg" icon={Printer} autoFocus onClick={() => void printReceipt(paymentId)}>
              Print receipt
            </Button>
          )}
          <Button size="lg" iconRight={ArrowRight} autoFocus={!paymentId} onClick={() => go("collect")}>
            Next student
          </Button>
        </div>
      </div>
    </Card>
  );
}
