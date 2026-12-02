// "Confirm bank payment": the parent paid into a school bank account and sent a screenshot.
// The office checks it, chooses the account, attaches the screenshot and saves the payment.
import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, Check, CheckCircle2, Landmark, Printer } from "lucide-react";
import { api, errorText, type BankAccount, type CollectInfo, type InvoiceRow } from "../lib/api";
import { useApp } from "../lib/app";
import { useDocPrinters } from "../lib/docs";
import { fmtDate, minorToInput, money, today, toMinor } from "../lib/format";
import { ProofDropZone, toProofInput, type PreparedProof } from "./PaymentProof";
import { Avatar, Button, cn, Field, Input, LoadingBlock, Modal, MoneyInput, Notice, useToast } from "./ui";

/** "Meezan Bank, 0123456789" */
export const bankAccountText = (a: BankAccount) => [a.bankName, a.accountNumber].filter(Boolean).join(", ");

/**
 * The school's bank accounts as cards to choose from. `value` "" = another account, null = none chosen yet.
 */
export function BankAccountCards({
  accounts,
  value,
  onChange,
  columns = 2,
  allowOther = true,
}: {
  accounts: BankAccount[];
  value: string | null;
  onChange: (id: string) => void;
  columns?: 1 | 2;
  allowOther?: boolean;
}) {
  const card = (active: boolean) =>
    cn(
      "flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors",
      active ? "border-brand-300 bg-brand-50/50 ring-1 ring-brand-200" : "border-ink-200 bg-white hover:border-ink-300",
    );
  const dot = (active: boolean) => (
    <span className={cn("mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", active ? "border-brand-600" : "border-ink-300")}>
      {active && <span className="h-2 w-2 rounded-full bg-brand-600" />}
    </span>
  );
  return (
    <div role="radiogroup" aria-label="School bank account the money was paid into" className={cn("grid gap-2.5", columns === 2 && "sm:grid-cols-2")}>
      {accounts.map((a) => {
        const active = value === a.id;
        return (
          <button
            key={a.id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`Paid into ${a.bankName} account ${a.accountNumber}`}
            onClick={() => onChange(a.id)}
            className={card(active)}
          >
            {dot(active)}
            <span className="min-w-0 text-sm">
              <span className="flex items-center gap-1.5 font-medium text-ink-900">
                <Landmark size={16} className="shrink-0 text-ink-400" />
                <span className="truncate">{a.bankName}</span>
              </span>
              {a.accountTitle && <span className="mt-0.5 block truncate text-xs text-ink-600">{a.accountTitle}</span>}
              <span className="num mt-0.5 block text-xs text-ink-700">Account no. {a.accountNumber}</span>
              {a.iban && <span className="num block truncate text-xs text-ink-500">IBAN {a.iban}</span>}
              {a.branch && <span className="block truncate text-xs text-ink-500">{a.branch}</span>}
            </span>
          </button>
        );
      })}
      {allowOther && (
        <button
          type="button"
          role="radio"
          aria-checked={value === ""}
          aria-label="Paid into another account"
          onClick={() => onChange("")}
          className={card(value === "")}
        >
          {dot(value === "")}
          <span className="text-sm">
            <span className="block font-medium text-ink-900">Other account</span>
            <span className="mt-0.5 block text-xs text-ink-500">Not one of these, or not sure</span>
          </span>
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- confirm bank payment

export function BankPaymentModal(props: {
  open: boolean;
  onClose: () => void;
  studentId: string;
  /** The voucher the parent says they paid (amount defaults to what is still due on it). */
  invoice?: InvoiceRow;
  /** Called after saving with the new payment id (null when nothing was received). */
  onSaved?: (paymentId: string | null) => void;
}) {
  if (!props.open || !props.studentId) return null;
  return <BankPaymentWindow {...props} />;
}

interface Saved {
  paymentId: string | null;
  receiptNo: string;
  amount: number;
  remaining: number;
}

function BankPaymentWindow({
  onClose,
  studentId,
  invoice,
  onSaved,
}: {
  onClose: () => void;
  studentId: string;
  invoice?: InvoiceRow;
  onSaved?: (paymentId: string | null) => void;
}) {
  const { can, bumpData } = useApp();
  const toast = useToast();
  const { printReceipt } = useDocPrinters();

  const [info, setInfo] = useState<CollectInfo | null>(null);
  const [accounts, setAccounts] = useState<BankAccount[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [accountId, setAccountId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState("");
  const [proof, setProof] = useState<PreparedProof | null>(null);
  const [step, setStep] = useState<"form" | "review" | "done">("form");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);

  // The voucher as it is now (it may have been part paid since the list was loaded).
  const voucher = invoice ? (info?.openInvoices.find((i) => i.id === invoice.id) ?? invoice) : undefined;
  const voucherPaid = !!invoice && !!info && !info.openInvoices.some((i) => i.id === invoice.id);

  const invoiceId = invoice?.id;
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const ci = await api.collectInfo(studentId);
        const all = await api.listBankAccounts(ci.student.campusId);
        if (!live) return;
        const active = all.filter((a) => a.active);
        setInfo(ci);
        setAccounts(active);
        if (active.length === 1) setAccountId(active[0]!.id);
        else if (active.length === 0) setAccountId("");
        const open = invoiceId ? ci.openInvoices.find((i) => i.id === invoiceId) : undefined;
        const start = invoiceId ? (open?.balance ?? 0) : ci.balance;
        if (start > 0) setAmount(minorToInput(start));
      } catch (e) {
        if (live) setLoadErr(errorText(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [studentId, invoiceId]);

  const amountM = toMinor(amount);
  const remaining = (info?.balance ?? 0) - (Number.isNaN(amountM) ? 0 : amountM);
  const account = accounts.find((a) => a.id === accountId);
  const accountText = account ? bankAccountText(account) : "Other account";

  const review = () => {
    if (Number.isNaN(amountM) || amountM <= 0) return setErr("Please enter the amount paid as a number, for example 5500.");
    if (!date) return setErr("Please enter the date the money was paid.");
    if (date > today()) return setErr("The payment date cannot be in the future.");
    if (accountId === null) return setErr("Please choose the account the money was paid into, or Other account.");
    setErr(null);
    setStep("review");
  };

  const save = async () => {
    if (!info) return;
    setBusy(true);
    setErr(null);
    try {
      const id = await api.collectPayment({
        studentId,
        amount: amountM,
        date,
        method: "bank",
        reference: reference.trim(),
        note: voucher ? `Bank payment for fee voucher ${voucher.number}` : "",
        discount: 0,
        discountReason: "",
        fine: 0,
        fineInvoiceIds: [],
        bankAccountId: accountId || undefined,
        proof: proof ? toProofInput(proof) : undefined,
      });
      let receiptNo = "";
      if (id) {
        try {
          receiptNo = (await api.receiptDoc(id)).payment.receiptNo;
        } catch {
          // The number is still printed on the receipt itself.
        }
      }
      toast.success(receiptNo ? `Bank payment saved. Receipt ${receiptNo}.` : "Bank payment saved.");
      setSaved({ paymentId: id, receiptNo, amount: amountM, remaining });
      setStep("done");
      bumpData();
      onSaved?.(id);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const s = info?.student;
  const classText = s ? [info.className, s.section].filter(Boolean).join(" ") : "";

  let footer: ReactNode;
  if (!info || !can("accountant")) {
    footer = (
      <Button variant="primary" onClick={onClose}>
        Close
      </Button>
    );
  } else if (step === "form") {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" iconRight={ArrowRight} onClick={review}>
          Next: check
        </Button>
      </>
    );
  } else if (step === "review") {
    footer = (
      <>
        <Button variant="ghost" disabled={busy} onClick={() => setStep("form")}>
          Go back and change
        </Button>
        <Button variant="primary" icon={Check} loading={busy} onClick={() => void save()}>
          Save payment
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {saved?.paymentId && (
          <Button
            variant="primary"
            icon={Printer}
            autoFocus
            onClick={() => {
              const id = saved.paymentId!;
              onClose();
              void printReceipt(id);
            }}
          >
            Print receipt
          </Button>
        )}
      </>
    );
  }

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={step === "review" ? "Please check before saving" : "Confirm bank payment"}
      subtitle={
        step === "form"
          ? "The parent paid into the school's bank account. Check the screenshot, then save the payment."
          : step === "review"
            ? "Make sure this matches the parent's screenshot and the bank account."
            : undefined
      }
      size="lg"
      footer={footer}
    >
      {loadErr ? (
        <Notice tone="error" title="Could not open this student">
          {loadErr}
        </Notice>
      ) : !info || !s ? (
        <LoadingBlock />
      ) : !can("accountant") ? (
        <Notice tone="info">Only accountants can confirm payments.</Notice>
      ) : step === "done" && saved ? (
        <div className="py-4 text-center">
          <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
            <CheckCircle2 size={28} />
          </span>
          <h3 className="mt-3 text-lg font-semibold text-ink-900">Payment saved</h3>
          {saved.receiptNo && (
            <p className="mt-1 text-sm text-ink-500">
              Receipt no. <span className="font-semibold text-ink-900">{saved.receiptNo}</span>
            </p>
          )}
          <p className="num mt-4 text-3xl font-semibold tracking-tight text-ink-900">{money(saved.amount)}</p>
          <p className="mt-1 text-sm text-ink-500">
            paid by {s.name} into {accountText}
          </p>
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
        </div>
      ) : (
        <div className="space-y-5">
          {/* Who is paying */}
          <div className="flex items-center gap-3 rounded-xl border border-ink-200 p-3.5">
            <Avatar name={s.name} size={40} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-ink-900">{s.name}</p>
              <p className="text-xs text-ink-500">
                Adm. {s.admissionNo}
                {classText && `, ${classText}`}
                {s.fatherName && `, father / guardian ${s.fatherName}`}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-ink-500">{info.balance >= 0 ? "Still due" : "Paid in advance"}</p>
              <p className={cn("num font-semibold", info.balance > 0 ? "text-brand-700" : "text-emerald-700")}>{money(Math.abs(info.balance))}</p>
            </div>
          </div>

          {voucher && (
            <div className="rounded-xl bg-ink-50 px-4 py-3 text-sm">
              <span className="text-ink-600">Fee voucher </span>
              <span className="font-medium text-ink-900">{voucher.number}</span>
              <span className="text-ink-600">, {voucher.periodLabel}. </span>
              {voucherPaid ? (
                <span className="font-medium text-emerald-700">This voucher is already paid.</span>
              ) : (
                <span className="text-ink-600">
                  Still due on it: <span className="num font-medium text-ink-900">{money(voucher.balance)}</span>
                </span>
              )}
            </div>
          )}

          {step === "form" ? (
            <>
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-ink-700">
                  Paid into which account?<span className="ml-0.5 text-brand-600">*</span>
                </p>
                {accounts.length === 0 && (
                  <div className="mb-2.5">
                    <Notice tone="warning" title="No bank accounts added yet">
                      An administrator can add the campus bank accounts in Settings, Campuses. You can still save this payment with Other account.
                    </Notice>
                  </div>
                )}
                <BankAccountCards accounts={accounts} value={accountId} onChange={setAccountId} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Amount paid" required hint="The money is used for the oldest unpaid fee first.">
                  <MoneyInput value={amount} onChange={setAmount} label="Amount paid into the bank" />
                </Field>
                <Field label="Date paid" required>
                  <Input type="date" aria-label="Date the money was paid" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
                </Field>
              </div>

              <Field label="Transaction or reference no." hint="Optional. From the screenshot, helps to match the bank statement.">
                <Input aria-label="Transaction or reference number" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. 00123456" />
              </Field>

              <div>
                <p className="mb-1.5 text-[13px] font-medium text-ink-700">Screenshot from the parent</p>
                <ProofDropZone value={proof} onChange={setProof} name="bank payment screenshot" />
              </div>

              {info.suggestedFine > 0 && (
                <p className="text-xs text-ink-500">
                  This student also has a late fine of {money(info.suggestedFine)} on overdue vouchers. It is not added here. You can charge or waive it on
                  the Collect fee screen.
                </p>
              )}
            </>
          ) : (
            <>
              <div className="rounded-xl border border-ink-200 px-4 py-3 text-center">
                <p className="text-xs text-ink-500">Amount paid into the bank</p>
                <p className="num mt-0.5 text-2xl font-semibold text-ink-900">{money(amountM)}</p>
              </div>
              <dl className="space-y-2 text-sm">
                <ReviewRow label="Paid into" value={accountText} />
                <ReviewRow label="Date paid" value={fmtDate(date)} />
                <ReviewRow label="Transaction or reference no." value={reference.trim() || "Not given"} />
                <ReviewRow label="Screenshot" value={proof ? proof.fileName : "Not attached"} />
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
              {proof ? (
                proof.mime.startsWith("image/") && (
                  <div className="flex justify-center rounded-xl bg-ink-50 p-2">
                    <img src={`data:${proof.mime};base64,${proof.dataBase64}`} alt="The parent's screenshot" className="max-h-56 rounded-lg object-contain" />
                  </div>
                )
              ) : (
                <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
                  <div>
                    <p className="font-medium">No screenshot attached</p>
                    <p className="mt-0.5 opacity-90">It is best to keep the parent's screenshot with the payment. You can still save, and attach it later on the Payments screen.</p>
                  </div>
                </div>
              )}
              <p className="text-xs text-ink-500">The money is used for the oldest unpaid fee first. A receipt is made when you save.</p>
            </>
          )}

          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}
    </Modal>
  );
}

function ReviewRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-500">{label}</dt>
      <dd className={cn("min-w-0 truncate text-right", strong ? "font-semibold text-ink-900" : "text-ink-800")}>{value}</dd>
    </div>
  );
}
