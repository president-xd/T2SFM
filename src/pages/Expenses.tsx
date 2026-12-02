// Money the campus spends: list, filter, add, edit and remove expenses.
import { useMemo, useRef, useState } from "react";
import { FileSpreadsheet, Plus, Printer, Tags, Trash2, WalletCards } from "lucide-react";
import { api, errorText, type Expense } from "../lib/api";
import { useApp, useDebounced, useLoad, useUnsavedGuard } from "../lib/app";
import { firstOfMonth, fmtDate, lastOfMonth, major, methodLabel, minorToInput, money, PAYMENT_METHODS, toMinor, today } from "../lib/format";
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
  Modal,
  MoneyInput,
  Notice,
  PageHeader,
  SearchBox,
  Select,
  StatCard,
  Toolbar,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";

const entries = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "entry" : "entries"}`;

// ---------------------------------------------------------------- add / edit form

interface Draft {
  date: string;
  category: string;
  description: string;
  amount: string;
  method: string;
  paidTo: string;
  reference: string;
}

type Errors = Partial<Record<keyof Draft, string>>;

function toDraft(e: Expense | null): Draft {
  if (!e) return { date: today(), category: "", description: "", amount: "", method: "cash", paidTo: "", reference: "" };
  return {
    date: e.date,
    category: e.category,
    description: e.description,
    amount: minorToInput(e.amount),
    method: e.method || "cash",
    paidTo: e.paidTo,
    reference: e.reference,
  };
}

function ExpenseModal({ expense, categories, onClose }: { expense: Expense | null; categories: string[]; onClose: () => void }) {
  const { bumpData, can, campus } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const initial = useMemo(() => toDraft(expense), [expense]);
  const [f, setF] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  // True while a confirm box is showing, so Esc or a second click cannot open another one.
  const asking = useRef(false);
  const dirty = (Object.keys(f) as (keyof Draft)[]).some((k) => f[k] !== initial[k]);
  useUnsavedGuard(dirty);

  const set = (k: keyof Draft, v: string) => {
    setF((p) => ({ ...p, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };

  const confirm = async (opts: Parameters<typeof dialogs.confirm>[0]) => {
    asking.current = true;
    try {
      return await dialogs.confirm(opts);
    } finally {
      asking.current = false;
    }
  };

  const requestClose = async () => {
    if (busy || asking.current) return;
    if (dirty) {
      const ok = await confirm({
        title: "Discard your changes?",
        message: "What you typed for this expense will not be saved.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        tone: "danger",
      });
      if (!ok) return;
    }
    onClose();
  };

  const save = async () => {
    if (busy || asking.current) return;
    const amount = toMinor(f.amount);
    const category = f.category.trim();
    const errs: Errors = {};
    if (!f.date) errs.date = "Please choose the date.";
    if (!category) errs.category = "Please choose or type a category.";
    if (Number.isNaN(amount) || amount <= 0) errs.amount = "Please enter an amount more than zero.";
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const ok = await confirm({
      title: expense ? "Save changes?" : "Save this expense?",
      message: `Save expense of ${money(amount)} for ${category}?`,
      confirmLabel: "Save expense",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.saveExpense({
        id: expense?.id,
        date: f.date,
        category,
        description: f.description.trim(),
        amount,
        method: f.method,
        paidTo: f.paidTo.trim(),
        reference: f.reference.trim(),
      });
      toast.success(expense ? "Expense updated." : "Expense saved.");
      bumpData();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!expense || busy || asking.current) return;
    const ok = await confirm({
      title: "Delete this expense?",
      message: `${money(expense.amount)} for ${expense.category} on ${fmtDate(expense.date)} will be removed from all lists and reports.`,
      confirmLabel: "Delete expense",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteExpense(expense.id);
      toast.success("Expense deleted.");
      bumpData();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => void requestClose()}
      title={expense ? "Edit expense" : "Add expense"}
      subtitle={campus.name ? `Money spent by ${campus.name}` : undefined}
      footer={
        <>
          {expense && can("accountant") && (
            <Button variant="danger" icon={Trash2} className="mr-auto" onClick={() => void remove()} disabled={busy}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={() => void requestClose()} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="expense-form" loading={busy}>
            {expense ? "Save changes" : "Save expense"}
          </Button>
        </>
      }
    >
      <form
        id="expense-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="grid grid-cols-2 gap-4"
      >
        <Field label="Date" required error={errors.date}>
          <Input type="date" value={f.date} onChange={(e) => set("date", e.target.value)} />
        </Field>
        <Field label="Amount" required error={errors.amount}>
          <MoneyInput value={f.amount} onChange={(v) => set("amount", v)} autoFocus={!expense} />
        </Field>
        <Field label="Category" required error={errors.category} hint="Pick one from the list or type a new one.">
          <Input
            list="expense-category-list"
            value={f.category}
            onChange={(e) => set("category", e.target.value)}
            placeholder="For example, Electricity"
          />
          <datalist id="expense-category-list">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label="Paid by">
          <Select value={f.method} onChange={(e) => set("method", e.target.value)}>
            {PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Details" className="col-span-2">
          <Input value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="What was this payment for?" />
        </Field>
        <Field label="Paid to">
          <Input value={f.paidTo} onChange={(e) => set("paidTo", e.target.value)} placeholder="Person or company" />
        </Field>
        <Field label="Receipt or bill no.">
          <Input value={f.reference} onChange={(e) => set("reference", e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- page

export function ExpensesPage() {
  const { can, campus } = useApp();
  const { printReport, exportExcel } = useReportTools();
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState(lastOfMonth());
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const [editing, setEditing] = useState<Expense | "new" | null>(null);
  const canEdit = can("accountant");

  const { data, error, loading } = useLoad(() => api.listExpenses({ from, to, category, search: q }), [from, to, category, q]);
  const cats = useLoad(() => api.expenseCategories(), []);
  const rows = data ?? [];
  const total = rows.reduce((s, e) => s + e.amount, 0);

  const top = useMemo(() => {
    const by = new Map<string, number>();
    for (const e of rows) by.set(e.category, (by.get(e.category) ?? 0) + e.amount);
    let best: { name: string; amount: number } | null = null;
    for (const [name, amount] of by) if (!best || amount > best.amount) best = { name, amount };
    return best;
  }, [rows]);

  const subtitle = [`${from ? fmtDate(from) : "Start"} to ${to ? fmtDate(to) : "today"}`, category, q && `matching "${q}"`].filter(Boolean).join(", ");

  const columns: Column<Expense>[] = [
    { key: "date", header: "Date", width: "110px", cell: (e) => <span className="whitespace-nowrap">{fmtDate(e.date)}</span>, sortValue: (e) => e.date },
    { key: "category", header: "Category", cell: (e) => <span className="font-medium text-ink-800">{e.category}</span>, sortValue: (e) => e.category },
    {
      key: "details",
      header: "Details",
      cell: (e) => (
        <span className="block max-w-[320px]">
          <span className="block truncate">{e.description || <span className="text-ink-300">No details</span>}</span>
          {e.reference && <span className="block text-xs text-ink-400">Bill no. {e.reference}</span>}
        </span>
      ),
    },
    { key: "paidTo", header: "Paid to", cell: (e) => e.paidTo, sortValue: (e) => e.paidTo },
    { key: "method", header: "Paid by", cell: (e) => methodLabel(e.method), sortValue: (e) => methodLabel(e.method) },
    { key: "amount", header: "Amount", align: "right", cell: (e) => <span className="font-medium text-ink-900">{money(e.amount)}</span>, sortValue: (e) => e.amount },
    { key: "by", header: "Added by", cell: (e) => <span className="text-ink-500">{e.createdByName}</span>, sortValue: (e) => e.createdByName },
  ];

  const print = () =>
    printReport({
      title: "Expenses",
      subtitle,
      landscape: true,
      summary: [["Total spent", money(total)], ["Entries", rows.length.toLocaleString("en-US")], ...(top ? [["Top category", `${top.name}, ${money(top.amount)}`] as [string, string]] : [])],
      columns: [
        { header: "Date" },
        { header: "Category" },
        { header: "Details" },
        { header: "Paid to" },
        { header: "Paid by" },
        { header: "Bill no." },
        { header: "Added by" },
        { header: "Amount", align: "right" },
      ],
      rows: rows.map((e) => [fmtDate(e.date), e.category, e.description, e.paidTo, methodLabel(e.method), e.reference, e.createdByName, money(e.amount)]),
      totals: [`Total, ${entries(rows.length)}`, "", "", "", "", "", "", money(total)],
    });

  const excel = () =>
    void exportExcel({
      fileName: "Expenses",
      title: "Expenses",
      subtitle,
      columns: ["Date", "Category", "Details", "Paid to", "Paid by", "Receipt or bill no.", "Added by", "Amount"],
      rows: [
        ...rows.map((e) => [fmtDate(e.date), e.category, e.description, e.paidTo, methodLabel(e.method), e.reference, e.createdByName, major(e.amount)]),
        ["Total", "", "", "", "", "", "", major(total)],
      ],
    });

  return (
    <>
      <PageHeader
        title="Expenses"
        subtitle={campus.name ? `Money spent by ${campus.name}` : undefined}
        actions={
          <>
            <Button icon={Printer} onClick={print} disabled={!rows.length}>
              Print
            </Button>
            <Button icon={FileSpreadsheet} onClick={excel} disabled={!rows.length}>
              Excel
            </Button>
            {canEdit && (
              <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>
                Add expense
              </Button>
            )}
          </>
        }
      />

      <Toolbar>
        <Field label="From" className="w-40">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To" className="w-40">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Category" className="w-56">
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {(cats.data ?? []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
        <SearchBox value={search} onChange={setSearch} placeholder="Search details, paid to or bill no." className="w-72" />
      </Toolbar>

      {error && (
        <div className="mb-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      <div className={cn("space-y-5 transition-opacity", loading && data && "opacity-70")}>
        <div className="grid grid-cols-2 gap-4">
          <StatCard label="Total spent" value={money(total)} hint={`${entries(rows.length)}, ${subtitle}`} icon={WalletCards} tone="brand" />
          <StatCard
            label="Top category"
            value={top ? top.name : "None"}
            hint={top ? `${money(top.amount)}${total > 0 ? `, ${Math.round((top.amount / total) * 100)}% of the total` : ""}` : "No expenses for these choices"}
            icon={Tags}
          />
        </div>

        <Card padded={false}>
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(e) => e.id}
            loading={loading && !data}
            onRowClick={canEdit ? (e) => setEditing(e) : undefined}
            empty={
              <EmptyState
                icon={WalletCards}
                title="No expenses found"
                text={q || category ? "Nothing matches these choices. Try a different search or category." : "No money spent has been recorded for these dates yet."}
                action={
                  canEdit ? (
                    <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>
                      Add expense
                    </Button>
                  ) : undefined
                }
              />
            }
            footer={
              <>
                <FootCell colSpan={5}>Total, {entries(rows.length)}</FootCell>
                <FootCell align="right">{money(total)}</FootCell>
                <FootCell />
              </>
            }
          />
        </Card>
      </div>

      {editing && (
        <ExpenseModal
          key={editing === "new" ? "new" : editing.id}
          expense={editing === "new" ? null : editing}
          categories={cats.data ?? []}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
