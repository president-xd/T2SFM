import { useEffect, useMemo, useState } from "react";
import { Pencil, Plus, Save, Trash2, Undo2 } from "lucide-react";
import { api, errorText, type ClassRow, type FeeHead } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { MONTH_NAMES, minorToInput, money, toMinor } from "../lib/format";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  DataTable,
  EmptyState,
  Field,
  IconButton,
  Input,
  LoadingBlock,
  Modal,
  Notice,
  PageHeader,
  Switch,
  Tabs,
  useDialogs,
  useToast,
} from "../components/ui";

type Tab = "classes" | "fees" | "structure";

export function ClassesPage() {
  const { route, campus } = useApp();
  const [tab, setTab] = useState<Tab>((route.tab as Tab) || "structure");
  return (
    <>
      <PageHeader title="Classes and fees" subtitle={`Classes, fee types and monthly fee amounts for ${campus.name}.`} />
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: "structure", label: "Fee amounts" },
          { id: "classes", label: "Classes" },
          { id: "fees", label: "Fee types" },
        ]}
      />
      {tab === "classes" && <ClassesTab />}
      {tab === "fees" && <FeeTypesTab />}
      {tab === "structure" && <StructureTab />}
    </>
  );
}

// ---------------------------------------------------------------- classes

function ClassesTab() {
  const { can, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { data, loading } = useLoad(() => api.listClasses());
  const [editing, setEditing] = useState<Partial<ClassRow> | null>(null);
  const admin = can("admin");

  return (
    <Card
      title="Classes"
      subtitle="Sections are written with commas, for example A, B, C."
      actions={
        admin && (
          <Button variant="primary" icon={Plus} onClick={() => setEditing({ name: "", sections: "A", sortOrder: (data?.length ?? 0) + 1 })}>
            Add class
          </Button>
        )
      }
      padded={false}
    >
      <DataTable
        loading={loading}
        rows={data ?? []}
        rowKey={(r) => r.id}
        onRowClick={admin ? (r) => setEditing(r) : undefined}
        empty={<EmptyState title="No classes yet" text="Add the classes taught at this campus." />}
        columns={[
          { key: "order", header: "Order", width: "80px", cell: (r) => <span className="text-ink-400">{r.sortOrder}</span> },
          { key: "name", header: "Class", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          {
            key: "sections",
            header: "Sections",
            cell: (r) =>
              r.sections ? (
                <span className="flex flex-wrap gap-1">
                  {r.sections.split(",").map((s) => (
                    <Badge key={s}>{s}</Badge>
                  ))}
                </span>
              ) : (
                <span className="text-ink-400">None</span>
              ),
          },
          { key: "students", header: "Students studying", align: "right", cell: (r) => r.studentCount },
          {
            key: "actions",
            header: "",
            width: "90px",
            align: "right",
            cell: (r) =>
              admin && (
                <span className="flex justify-end gap-1">
                  <IconButton icon={Pencil} label="Edit" onClick={() => setEditing(r)} />
                  <IconButton
                    icon={Trash2}
                    label="Remove"
                    tone="danger"
                    onClick={async () => {
                      const ok = await dialogs.confirm({
                        title: `Remove ${r.name}?`,
                        message: "The class will no longer appear in lists. Students must be moved to another class first.",
                        confirmLabel: "Remove class",
                        tone: "danger",
                      });
                      if (!ok) return;
                      try {
                        await api.deleteClass(r.id);
                        toast.success(`${r.name} removed.`);
                        bumpData();
                      } catch (e) {
                        toast.error(errorText(e));
                      }
                    }}
                  />
                </span>
              ),
          },
        ]}
      />
      <ClassModal value={editing} onClose={() => setEditing(null)} onSaved={bumpData} />
    </Card>
  );
}

function ClassModal({ value, onClose, onSaved }: { value: Partial<ClassRow> | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [sections, setSections] = useState("");
  const [order, setOrder] = useState("1");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (value) {
      setName(value.name ?? "");
      setSections((value.sections ?? "").split(",").join(", "));
      setOrder(String(value.sortOrder ?? 1));
    }
  }, [value]);
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      title={value?.id ? `Edit ${value.name}` : "Add class"}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api.saveClass({ id: value?.id, name, sections, sortOrder: Number(order) || 0 });
                toast.success("Class saved.");
                onSaved();
                onClose();
              } catch (e) {
                toast.error(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Class name" required>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Class 5" />
        </Field>
        <Field label="Sections" hint="Separate with commas. Leave empty if the class has one section.">
          <Input value={sections} onChange={(e) => setSections(e.target.value)} placeholder="A, B" />
        </Field>
        <Field label="Order in lists" hint="Smaller numbers come first.">
          <Input type="number" value={order} onChange={(e) => setOrder(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- fee types

export function describeFeeHead(h: FeeHead): string {
  if (h.frequency === "once") return "One time, for example at admission";
  const months = h.months.split(",").filter(Boolean).map(Number);
  if (!months.length) return "Every month";
  return `Only in ${months.map((m) => MONTH_NAMES[m - 1]).join(", ")}`;
}

function FeeTypesTab() {
  const { can, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { data, loading } = useLoad(() => api.listFeeHeads());
  const [editing, setEditing] = useState<Partial<FeeHead> | null>(null);
  const admin = can("admin");
  return (
    <Card
      title="Fee types"
      subtitle="Monthly fee types go on fee vouchers automatically. One-time fees are added when a student is admitted."
      actions={
        admin && (
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => setEditing({ name: "", frequency: "monthly", months: "", active: true, sortOrder: (data?.length ?? 0) + 1 })}
          >
            Add fee type
          </Button>
        )
      }
      padded={false}
    >
      <DataTable
        loading={loading}
        rows={data ?? []}
        rowKey={(r) => r.id}
        onRowClick={admin ? (r) => setEditing(r) : undefined}
        empty={<EmptyState title="No fee types yet" text="Add fee types such as Tuition Fee, Admission Fee or Transport Fee." />}
        columns={[
          { key: "name", header: "Fee type", cell: (r) => <span className="font-medium text-ink-900">{r.name}</span> },
          { key: "when", header: "Charged", cell: (r) => describeFeeHead(r) },
          { key: "status", header: "Status", cell: (r) => (r.active ? <Badge tone="green">In use</Badge> : <Badge>Not in use</Badge>) },
          {
            key: "actions",
            header: "",
            width: "90px",
            align: "right",
            cell: (r) =>
              admin && (
                <span className="flex justify-end gap-1">
                  <IconButton icon={Pencil} label="Edit" onClick={() => setEditing(r)} />
                  <IconButton
                    icon={Trash2}
                    label="Remove"
                    tone="danger"
                    onClick={async () => {
                      const ok = await dialogs.confirm({
                        title: `Remove ${r.name}?`,
                        message: "Vouchers already made keep this fee. It will not be added to new vouchers.",
                        confirmLabel: "Remove fee type",
                        tone: "danger",
                      });
                      if (!ok) return;
                      try {
                        await api.deleteFeeHead(r.id);
                        toast.success(`${r.name} removed.`);
                        bumpData();
                      } catch (e) {
                        toast.error(errorText(e));
                      }
                    }}
                  />
                </span>
              ),
          },
        ]}
      />
      <FeeHeadModal value={editing} onClose={() => setEditing(null)} onSaved={bumpData} />
    </Card>
  );
}

function FeeHeadModal({ value, onClose, onSaved }: { value: Partial<FeeHead> | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [frequency, setFrequency] = useState<"monthly" | "once">("monthly");
  const [months, setMonths] = useState<number[]>([]);
  const [active, setActive] = useState(true);
  const [order, setOrder] = useState("1");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (value) {
      setName(value.name ?? "");
      setFrequency(value.frequency ?? "monthly");
      const m = (value.months ?? "").split(",").filter(Boolean).map(Number);
      setMonths(m.length ? m : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      setActive(value.active ?? true);
      setOrder(String(value.sortOrder ?? 1));
    }
  }, [value]);
  const toggle = (m: number) => setMonths((xs) => (xs.includes(m) ? xs.filter((x) => x !== m) : [...xs, m].sort((a, b) => a - b)));
  const everyMonth = months.length === 12;
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      title={value?.id ? `Edit ${value.name}` : "Add fee type"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={frequency === "monthly" && months.length === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await api.saveFeeHead({
                  id: value?.id,
                  name,
                  frequency,
                  months: frequency === "monthly" && !everyMonth ? months.join(",") : "",
                  sortOrder: Number(order) || 0,
                  active,
                });
                toast.success("Fee type saved.");
                onSaved();
                onClose();
              } catch (e) {
                toast.error(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Name" required>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Tuition Fee" />
        </Field>
        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-700">How is it charged?</p>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ["monthly", "On monthly vouchers", "Added automatically when vouchers are made."],
                ["once", "One time", "For example the admission fee."],
              ] as const
            ).map(([v, title, text]) => (
              <button
                key={v}
                type="button"
                onClick={() => setFrequency(v)}
                className={cn(
                  "rounded-xl border p-3.5 text-left transition-colors",
                  frequency === v ? "border-brand-400 bg-brand-50/60 ring-1 ring-brand-200" : "border-ink-200 hover:border-ink-300",
                )}
              >
                <p className="text-sm font-medium text-ink-900">{title}</p>
                <p className="mt-0.5 text-xs text-ink-500">{text}</p>
              </button>
            ))}
          </div>
        </div>
        {frequency === "monthly" && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[13px] font-medium text-ink-700">Which months?</p>
              <button
                type="button"
                className="text-xs font-medium text-brand-700 hover:underline"
                onClick={() => setMonths(everyMonth ? [] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])}
              >
                {everyMonth ? "Clear all" : "Every month"}
              </button>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {MONTH_NAMES.map((m, i) => (
                <Checkbox key={m} checked={months.includes(i + 1)} onChange={() => toggle(i + 1)} label={m} />
              ))}
            </div>
            <p className="mt-2 text-xs text-ink-500">
              Tuition is usually every month. Annual charges or exam fees are usually in one or two months only.
            </p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Order on vouchers">
            <Input type="number" value={order} onChange={(e) => setOrder(e.target.value)} />
          </Field>
          <div className="pt-6">
            <Switch checked={active} onChange={setActive} label="In use" hint="Turn off to stop adding it to new vouchers." />
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- fee amounts grid

function StructureTab() {
  const { can, bumpData, campus } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const admin = can("admin");
  const { data, loading } = useLoad(async () => {
    const [classes, heads, fees] = await Promise.all([api.listClasses(), api.listFeeHeads(), api.getFeeStructure()]);
    return { classes, heads: heads.filter((h) => h.active), fees };
  });
  const saved = useMemo(() => {
    const m = new Map<string, number>();
    data?.fees.forEach((f) => m.set(`${f.classId}:${f.feeHeadId}`, f.amount));
    return m;
  }, [data]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /** Changed monthly amounts that may also be given to students already in the class. */
  const [offer, setOffer] = useState<ChangedFee[] | null>(null);
  useEffect(() => setDraft({}), [data]);

  if (loading && !data) return <LoadingBlock />;
  if (!data) return null;
  if (!data.classes.length || !data.heads.length) {
    return (
      <Card>
        <EmptyState title="Add classes and fee types first" text="Then come back here to enter how much each class pays." />
      </Card>
    );
  }

  const key = (c: string, h: string) => `${c}:${h}`;
  const valueOf = (k: string) => (k in draft ? draft[k]! : saved.has(k) ? minorToInput(saved.get(k)!) : "");
  const changes = Object.entries(draft).filter(([k, v]) => toMinor(v) !== (saved.get(k) ?? 0));
  const invalid = changes.some(([, v]) => Number.isNaN(toMinor(v)) || toMinor(v) < 0);
  const monthlyTotal = (classId: string) =>
    data.heads
      .filter((h) => h.frequency === "monthly" && !h.months)
      .reduce((sum, h) => sum + (toMinor(valueOf(key(classId, h.id))) || 0), 0);

  const save = async () => {
    const ok = await dialogs.confirm({
      title: "Save the new fee amounts?",
      message: (
        <>
          <p>
            {changes.length} amount{changes.length === 1 ? "" : "s"} will change for {campus.name}. New admissions get the new amounts.
          </p>
          <p className="mt-2">
            Students already admitted keep their own fee. Next, you can choose to give the new amount to students already in a class. Fee vouchers
            already made are not changed.
          </p>
        </>
      ),
      confirmLabel: "Save amounts",
    });
    if (!ok) return;
    const entries = changes.map(([k, v]) => {
      const [classId, feeHeadId] = k.split(":");
      return { classId: classId!, feeHeadId: feeHeadId!, amount: toMinor(v) };
    });
    // Monthly fees of classes with students: offer to update the students already there.
    const changedMonthly: ChangedFee[] = [];
    for (const e of entries) {
      const c = data.classes.find((x) => x.id === e.classId);
      const h = data.heads.find((x) => x.id === e.feeHeadId);
      if (c && h && h.frequency === "monthly" && c.studentCount > 0) {
        changedMonthly.push({ ...e, className: c.name, headName: h.name, students: c.studentCount });
      }
    }
    setBusy(true);
    try {
      await api.saveFeeStructure(entries);
      toast.success("Fee amounts saved.");
      bumpData();
      if (changedMonthly.length) setOffer(changedMonthly);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Fee amounts for new admissions"
      subtitle={admin ? "Type the amount for each class. Leave empty if the class does not pay that fee." : "Only an administrator can change these amounts."}
      actions={
        admin &&
        changes.length > 0 && (
          <>
            <Button variant="ghost" icon={Undo2} onClick={() => setDraft({})}>
              Undo changes
            </Button>
            <Button variant="primary" icon={Save} loading={busy} disabled={invalid} onClick={save}>
              Save {changes.length} change{changes.length === 1 ? "" : "s"}
            </Button>
          </>
        )
      }
      padded={false}
    >
      <div className="px-5 pt-4">
        <Notice tone="info">
          Students already admitted keep their own fee. New admissions get these amounts. Fees of current students go up at year-end promotion.
        </Notice>
      </div>
      {invalid && (
        <div className="px-5 pt-4">
          <Notice tone="warning">Some amounts are not valid numbers. Please check the boxes marked in red.</Notice>
        </div>
      )}
      <div className="overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 border-b border-ink-200 bg-ink-50 px-4 py-2.5 text-left text-xs font-medium text-ink-500">Class</th>
              {data.heads.map((h) => (
                <th key={h.id} className="min-w-[130px] border-b border-ink-200 bg-ink-50 px-3 py-2.5 text-right text-xs font-medium text-ink-500">
                  <span className="block text-ink-700">{h.name}</span>
                  <span className="block font-normal">{h.frequency === "once" ? "one time" : h.months ? "some months" : "monthly"}</span>
                </th>
              ))}
              <th className="min-w-[130px] border-b border-ink-200 bg-ink-50 px-4 py-2.5 text-right text-xs font-medium text-ink-500">Usual month</th>
            </tr>
          </thead>
          <tbody>
            {data.classes.map((c) => (
              <tr key={c.id} className="hover:bg-ink-50/60">
                <td className="sticky left-0 border-b border-ink-100 bg-white px-4 py-2 font-medium text-ink-900">{c.name}</td>
                {data.heads.map((h) => {
                  const k = key(c.id, h.id);
                  const v = valueOf(k);
                  const bad = Number.isNaN(toMinor(v));
                  const changed = k in draft && toMinor(draft[k]!) !== (saved.get(k) ?? 0);
                  return (
                    <td key={h.id} className="border-b border-ink-100 px-2 py-1.5">
                      <input
                        aria-label={`${c.name}, ${h.name}`}
                        disabled={!admin}
                        inputMode="decimal"
                        value={v}
                        placeholder="-"
                        onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value.replace(/[^\d.,]/g, "") }))}
                        className={cn(
                          "num h-8 w-full rounded-md border px-2 text-right text-sm focus:ring-3 focus:ring-brand-100 focus:outline-none disabled:bg-transparent",
                          bad ? "border-brand-400 bg-brand-50" : changed ? "border-amber-300 bg-amber-50" : "border-transparent hover:border-ink-200 focus:border-brand-400",
                        )}
                      />
                    </td>
                  );
                })}
                <td className="num border-b border-ink-100 px-4 py-2 text-right font-medium text-ink-800">{money(monthlyTotal(c.id))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-5 py-3 text-xs text-ink-500">
        "Usual month" adds the fees charged every month. Fees for some months only (such as annual charges) are added in those months.
      </p>
      <GiveToCurrentModal items={offer} onClose={() => setOffer(null)} />
    </Card>
  );
}

// ---------------------------------------------------------------- give a new class fee to current students

interface ChangedFee {
  classId: string;
  feeHeadId: string;
  amount: number;
  className: string;
  headName: string;
  /** Students studying in the class. */
  students: number;
}

/** After class fees change: optionally give the new amount to students already in those classes (default no). */
function GiveToCurrentModal({ items, onClose }: { items: ChangedFee[] | null; onClose: () => void }) {
  const { bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (items) {
      setTicked(new Set());
      setBusy(false);
    }
  }, [items]);

  const keyOf = (i: ChangedFee) => `${i.classId}:${i.feeHeadId}`;
  const chosen = (items ?? []).filter((i) => ticked.has(keyOf(i)));
  const studentTotal = chosen.reduce((t, i) => t + i.students, 0);

  const give = async () => {
    if (!chosen.length) return;
    const ok = await dialogs.confirm({
      title: `Change the fee of about ${studentTotal.toLocaleString("en-US")} students?`,
      message: (
        <>
          <ul className="list-disc space-y-1 pl-5 text-ink-700">
            {chosen.map((i) => (
              <li key={keyOf(i)}>
                {i.className}, {i.headName}: {money(i.amount)} for every student studying in the class
              </li>
            ))}
          </ul>
          <p className="mt-2">Their own amount for this fee is replaced. Fee vouchers already made do not change.</p>
        </>
      ),
      confirmLabel: "Yes, change their fee",
    });
    if (!ok) return;
    setBusy(true);
    let changed = 0;
    try {
      for (const i of chosen) changed += await api.applyClassFeeToStudents(i.classId, i.feeHeadId);
      toast.success(`New amount given to ${changed.toLocaleString("en-US")} student${changed === 1 ? "" : "s"}.`);
      bumpData();
      onClose();
    } catch (e) {
      toast.error(errorText(e));
      if (changed) bumpData();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!items}
      onClose={onClose}
      dismissable={!busy}
      title="Also give the new amount to students already in this class?"
      subtitle="Usually no. Students already admitted keep their own fee, and only new admissions pay the new amount."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            No, keep their fee
          </Button>
          <Button variant="primary" loading={busy} disabled={!chosen.length} onClick={() => void give()}>
            Give the new amount{chosen.length ? ` (${chosen.length})` : ""}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-600">Tick only the classes and fees where students already admitted should also pay the new amount.</p>
      <div className="overflow-hidden rounded-xl border border-ink-200">
        {(items ?? []).map((i) => {
          const k = keyOf(i);
          const on = ticked.has(k);
          return (
            <label key={k} className={cn("flex cursor-pointer items-center gap-3 border-t border-ink-100 px-4 py-3 first:border-t-0", on && "bg-brand-50/50")}>
              <input
                type="checkbox"
                aria-label={`Give ${i.className} ${i.headName} to current students`}
                className="h-4 w-4 shrink-0 cursor-pointer accent-brand-600"
                checked={on}
                onChange={(e) => {
                  const next = new Set(ticked);
                  if (e.target.checked) next.add(k);
                  else next.delete(k);
                  setTicked(next);
                }}
              />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block text-sm font-medium text-ink-800">
                  {i.className}, {i.headName}
                </span>
                <span className="mt-0.5 block text-xs text-ink-500">
                  {i.students.toLocaleString("en-US")} student{i.students === 1 ? "" : "s"} studying now
                </span>
              </span>
              <span className="num text-sm font-semibold text-ink-900">{money(i.amount)}</span>
            </label>
          );
        })}
      </div>
    </Modal>
  );
}
