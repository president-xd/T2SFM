import { useEffect, useMemo, useState, type ReactNode } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Building2,
  CloudCheck,
  KeyRound,
  Landmark,
  CloudOff,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { api, errorText, type BankAccount, type Campus, type CloudBackup, type LocalBackup, type Settings } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { fileStamp, fillTemplate, fmtDateTime, minorToInput, money, timeAgo, toMinor } from "../lib/format";
import {
  Badge,
  Button,
  Card,
  cn,
  EmptyState,
  Field,
  IconButton,
  Input,
  LoadingBlock,
  Modal,
  MoneyInput,
  Notice,
  PageHeader,
  Select,
  Switch,
  Tabs,
  Textarea,
  useDialogs,
  useToast,
} from "../components/ui";
import { CloudLinkForm } from "./auth";

type Tab = "school" | "campuses" | "vouchers" | "reminders" | "online" | "backups";

export function SettingsPage() {
  const { route, can, user } = useApp();
  const admin = can("admin");
  const items = [
    ...(admin
      ? ([
          { id: "school", label: "School" },
          ...(user.homeCampus ? [] : [{ id: "campuses", label: "Campuses" }]),
          { id: "vouchers", label: "Vouchers and receipts" },
          { id: "reminders", label: "Reminders" },
        ] as { id: Tab; label: string }[])
      : []),
    { id: "online" as Tab, label: "Online copy" },
    ...(can("accountant") ? [{ id: "backups" as Tab, label: "Backups" }] : []),
  ];
  const initial = items.some((i) => i.id === route.tab) ? (route.tab as Tab) : items[0]!.id;
  const [tab, setTab] = useState<Tab>(initial);
  useEffect(() => {
    if (route.tab && items.some((i) => i.id === route.tab)) setTab(route.tab as Tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.tab]);
  return (
    <>
      <PageHeader title="Settings" subtitle="How the app works for your school." />
      <Tabs items={items} value={tab} onChange={setTab} />
      <div className="max-w-[860px]">
        {tab === "school" && <SchoolTab />}
        {tab === "campuses" && <CampusesTab />}
        {tab === "vouchers" && <VouchersTab />}
        {tab === "reminders" && <RemindersTab />}
        {tab === "online" && <OnlineTab />}
        {tab === "backups" && <BackupsTab />}
      </div>
    </>
  );
}

/** Settings form state with a save bar that appears when something changed. */
function useSettingsForm(keys: string[]) {
  const { settings, refreshSettings } = useApp();
  const toast = useToast();
  const pick = (s: Settings) => Object.fromEntries(keys.map((k) => [k, s[k] ?? ""]));
  const [values, setValues] = useState<Settings>(() => pick(settings));
  const [busy, setBusy] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setValues(pick(settings)), [settings]);
  const dirty = keys.some((k) => (values[k] ?? "") !== (settings[k] ?? ""));
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));
  const saveAll = async (override?: Settings) => {
    setBusy(true);
    try {
      await api.saveSettings(override ?? values);
      await refreshSettings();
      toast.success("Settings saved.");
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const bar = (onSave?: () => void) =>
    dirty && (
      <div className="sticky bottom-4 mt-5 flex items-center justify-between rounded-xl border border-ink-200 bg-white px-5 py-3 shadow-pop">
        <span className="text-sm text-ink-600">You have changes that are not saved yet.</span>
        <span className="flex gap-2">
          <Button variant="ghost" onClick={() => setValues(pick(settings))}>
            Undo
          </Button>
          <Button variant="primary" icon={Save} loading={busy} onClick={onSave ?? (() => void saveAll())}>
            Save changes
          </Button>
        </span>
      </div>
    );
  return { values, set, bar, saveAll };
}

// ---------------------------------------------------------------- school

function SchoolTab() {
  const f = useSettingsForm(["school_name", "currency", "decimals", "academic_year"]);
  return (
    <>
      <Card title="School">
        <div className="grid grid-cols-2 gap-5">
          <Field label="School name" className="col-span-2">
            <Input value={f.values.school_name} onChange={(e) => f.set("school_name", e.target.value)} />
          </Field>
          <Field label="Currency" hint="Shown before amounts, for example Rs.">
            <Input value={f.values.currency} onChange={(e) => f.set("currency", e.target.value)} />
          </Field>
          <Field label="Paisa" hint="Most schools use whole rupees.">
            <Select value={f.values.decimals} onChange={(e) => f.set("decimals", e.target.value)}>
              <option value="0">Whole rupees (5,500)</option>
              <option value="2">Show paisa (5,500.00)</option>
            </Select>
          </Field>
          <Field label="Academic session" hint="For your reference, for example 2026-27.">
            <Input value={f.values.academic_year} onChange={(e) => f.set("academic_year", e.target.value)} />
          </Field>
        </div>
      </Card>
      {f.bar()}
    </>
  );
}

// ---------------------------------------------------------------- campuses

function CampusesTab() {
  const { campuses, bumpData, campus: current } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const [editing, setEditing] = useState<Partial<Campus> | null>(null);
  return (
    <>
      <Card
        title="Campuses"
        subtitle="Each campus keeps its own students, classes, fees and receipts. Use the switcher at the top to move between them."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setEditing({ name: "", code: "", address: "", phone: "", email: "", bankDetails: "" })}>
            Add campus
          </Button>
        }
        padded={false}
      >
        {campuses.map((c) => (
          <div key={c.id} className="flex items-start gap-4 border-b border-ink-100 px-5 py-4 last:border-0">
            <span className="mt-0.5 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
              <Building2 size={19} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink-900">
                {c.name} <Badge className="ml-1">{c.code}</Badge> {c.id === current.id && <Badge tone="green">Open now</Badge>}
              </p>
              <p className="mt-0.5 text-sm text-ink-500">{[c.address, c.phone].filter(Boolean).join("  ·  ") || "No address or phone added"}</p>
              {c.bankDetails && <p className="mt-1 text-xs whitespace-pre-line text-ink-500">{c.bankDetails}</p>}
            </div>
            <IconButton icon={Pencil} label="Edit" onClick={() => setEditing(c)} />
            <IconButton
              icon={Trash2}
              label="Remove"
              tone="danger"
              disabled={campuses.length < 2}
              onClick={async () => {
                const ok = await dialogs.confirm({
                  title: `Remove ${c.name}?`,
                  message: "Only a campus without any students can be removed.",
                  confirmLabel: "Remove campus",
                  tone: "danger",
                });
                if (!ok) return;
                try {
                  await api.deleteCampus(c.id);
                  toast.success("Campus removed.");
                  bumpData();
                } catch (e) {
                  toast.error(errorText(e));
                }
              }}
            />
          </div>
        ))}
      </Card>
      <CampusModal value={editing} onClose={() => setEditing(null)} onSaved={bumpData} />
      <div className="mt-5">
        <BankAccountsCard />
      </div>
    </>
  );
}

// ---------------------------------------------------------------- bank accounts

function BankAccountsCard() {
  const { campuses, user, campus: current, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const shown = user.homeCampus ? campuses.filter((c) => c.id === user.homeCampus) : campuses;
  const { data, loading } = useLoad(async () => {
    const lists = await Promise.all(shown.map((c) => api.listBankAccounts(c.id)));
    return shown.map((c, i) => ({ campus: c, accounts: lists[i] ?? [] }));
  }, [shown.map((c) => c.id).join(",")]);
  const [editing, setEditing] = useState<Partial<BankAccount> | null>(null);
  return (
    <Card
      title="Bank accounts"
      subtitle="Printed on every fee voucher so parents know where to pay. When a parent sends a screenshot, the office confirms the payment against one of these."
      actions={
        <Button
          variant="primary"
          icon={Plus}
          onClick={() => setEditing({ campusId: current.id, active: true, bankName: "", accountTitle: "", accountNumber: "", iban: "", branch: "" })}
        >
          Add bank account
        </Button>
      }
      padded={false}
    >
      {loading && !data ? (
        <LoadingBlock />
      ) : (
        (data ?? []).map(({ campus, accounts }) => (
          <div key={campus.id} className="border-b border-ink-100 last:border-0">
            <p className="bg-ink-50/70 px-5 py-2 text-xs font-medium tracking-wide text-ink-500 uppercase">{campus.name}</p>
            {accounts.length === 0 ? (
              <p className="px-5 py-4 text-sm text-ink-500">No bank account yet. Vouchers of this campus will not show where to pay.</p>
            ) : (
              accounts.map((a) => (
                <div key={a.id} className="flex items-start gap-4 px-5 py-3.5">
                  <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                    <Landmark size={17} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink-900">
                      {a.bankName} {!a.active && <Badge className="ml-1">Not shown on vouchers</Badge>}
                    </p>
                    <p className="text-sm text-ink-600">
                      {a.accountTitle && <>{a.accountTitle}, </>}
                      <span className="num">Account no. {a.accountNumber}</span>
                    </p>
                    <p className="text-xs text-ink-500">{[a.iban && `IBAN ${a.iban}`, a.branch].filter(Boolean).join("  ·  ")}</p>
                  </div>
                  <IconButton icon={Pencil} label={`Edit ${a.bankName} ${a.accountNumber}`} onClick={() => setEditing(a)} />
                  <IconButton
                    icon={Trash2}
                    label={`Remove ${a.bankName} ${a.accountNumber}`}
                    tone="danger"
                    onClick={async () => {
                      const ok = await dialogs.confirm({
                        title: `Remove ${a.bankName} account?`,
                        message: "New vouchers will no longer show this account. Payments already confirmed against it are not changed.",
                        confirmLabel: "Remove account",
                        tone: "danger",
                      });
                      if (!ok) return;
                      try {
                        await api.deleteBankAccount(a.id);
                        toast.success("Bank account removed.");
                        bumpData();
                      } catch (e) {
                        toast.error(errorText(e));
                      }
                    }}
                  />
                </div>
              ))
            )}
          </div>
        ))
      )}
      <BankAccountModal value={editing} campuses={shown} onClose={() => setEditing(null)} onSaved={bumpData} />
    </Card>
  );
}

function BankAccountModal({
  value,
  campuses,
  onClose,
  onSaved,
}: {
  value: Partial<BankAccount> | null;
  campuses: Campus[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [a, setA] = useState<Partial<BankAccount>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setA(value ?? {}), [value]);
  const set = <K extends keyof BankAccount>(k: K, v: BankAccount[K]) => setA((x) => ({ ...x, [k]: v }));
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      title={value?.id ? `Edit ${value.bankName} account` : "Add bank account"}
      subtitle="Check the account number carefully. It is printed on every fee voucher."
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
                await api.saveBankAccount({ ...a, id: a.id ?? "", sortOrder: a.sortOrder ?? 0, active: a.active ?? true });
                toast.success("Bank account saved.");
                onSaved();
                onClose();
              } catch (e) {
                toast.error(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save account
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        {!value?.id && campuses.length > 1 && (
          <Field label="Campus" className="col-span-2">
            <Select aria-label="Campus of the bank account" value={a.campusId ?? ""} onChange={(e) => set("campusId", e.target.value)}>
              {campuses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Bank name" required>
          <Input autoFocus value={a.bankName ?? ""} onChange={(e) => set("bankName", e.target.value)} placeholder="e.g. Meezan Bank" />
        </Field>
        <Field label="Branch">
          <Input value={a.branch ?? ""} onChange={(e) => set("branch", e.target.value)} placeholder="e.g. Jamshoro" />
        </Field>
        <Field label="Account title" className="col-span-2">
          <Input value={a.accountTitle ?? ""} onChange={(e) => set("accountTitle", e.target.value)} placeholder="e.g. The Smart School Jamshoro" />
        </Field>
        <Field label="Account number" required>
          <Input className="num" value={a.accountNumber ?? ""} onChange={(e) => set("accountNumber", e.target.value)} />
        </Field>
        <Field label="IBAN" hint="Optional, starts with PK.">
          <Input className="num uppercase" value={a.iban ?? ""} onChange={(e) => set("iban", e.target.value.toUpperCase())} />
        </Field>
        <div className="col-span-2">
          <Switch
            checked={a.active ?? true}
            onChange={(v) => set("active", v)}
            label="Show on fee vouchers"
            hint="Switch off for an account that should no longer be used."
          />
        </div>
      </div>
    </Modal>
  );
}

function CampusModal({ value, onClose, onSaved }: { value: Partial<Campus> | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [c, setC] = useState<Partial<Campus>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => setC(value ?? {}), [value]);
  const set = (k: keyof Campus, v: string) => setC((x) => ({ ...x, [k]: v }));
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      title={value?.id ? `Edit ${value.name}` : "Add campus"}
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
                await api.saveCampus({ ...c, id: c.id ?? "", sortOrder: c.sortOrder ?? 0 });
                toast.success("Campus saved.");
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
      <div className="grid grid-cols-[1fr_140px] gap-4">
        <Field label="Campus name" required>
          <Input autoFocus value={c.name ?? ""} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Jamshoro Campus" />
        </Field>
        <Field label="Short code" hint="Starts receipt numbers.">
          <Input value={c.code ?? ""} maxLength={5} onChange={(e) => set("code", e.target.value.toUpperCase())} placeholder="JAM" />
        </Field>
        <Field label="Address" className="col-span-2">
          <Input value={c.address ?? ""} onChange={(e) => set("address", e.target.value)} />
        </Field>
        <Field label="Phone numbers">
          <Input value={c.phone ?? ""} onChange={(e) => set("phone", e.target.value)} />
        </Field>
        <Field label="Email">
          <Input value={c.email ?? ""} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field label="Other payment note for vouchers" className="col-span-2" hint="Optional. Only printed when this campus has no bank account added below.">
          <Textarea rows={3} value={c.bankDetails ?? ""} onChange={(e) => set("bankDetails", e.target.value)} />
        </Field>
      </div>
      {!value?.id && (
        <p className="mt-4 text-xs text-ink-500">
          The usual classes and fee types are added to the new campus to start with. Switch to it and enter its fee amounts in Classes and fees.
        </p>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- vouchers and receipts

function VouchersTab() {
  const f = useSettingsForm(["voucher_due_day", "voucher_note", "late_fee_mode", "late_fee_amount", "late_fee_max", "receipt_size", "receipt_footer"]);
  const [amount, setAmount] = useState("");
  const [max, setMax] = useState("");
  useEffect(() => {
    setAmount(minorToInput(Number(f.values.late_fee_amount) || 0));
    setMax(minorToInput(Number(f.values.late_fee_max) || 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.values.late_fee_amount, f.values.late_fee_max]);
  const sync = (key: string, text: string, setter: (v: string) => void) => {
    setter(text);
    const m = toMinor(text);
    if (!Number.isNaN(m)) f.set(key, String(m));
  };
  const mode = f.values.late_fee_mode;
  return (
    <div className="space-y-5">
      <Card title="Fee vouchers">
        <div className="grid grid-cols-[180px_1fr] gap-5">
          <Field label="Due on day" hint="Day of the month.">
            <Select value={f.values.voucher_due_day} onChange={(e) => f.set("voucher_due_day", e.target.value)}>
              {Array.from({ length: 28 }, (_, i) => String(i + 1)).map((d) => (
                <option key={d}>{d}</option>
              ))}
            </Select>
          </Field>
          <Field label="Note printed on vouchers">
            <Textarea rows={2} value={f.values.voucher_note} onChange={(e) => f.set("voucher_note", e.target.value)} />
          </Field>
        </div>
      </Card>
      <Card title="Late payment fine" subtitle="Suggested when a fee is collected after the due date. It can always be changed or waived at the counter.">
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            {(
              [
                ["none", "No fine"],
                ["fixed", "Fixed amount"],
                ["per_day", "Amount per day"],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => f.set("late_fee_mode", v)}
                className={cn(
                  "rounded-xl border px-4 py-3 text-left text-sm font-medium transition-colors",
                  mode === v ? "border-brand-400 bg-brand-50/60 text-brand-800 ring-1 ring-brand-200" : "border-ink-200 text-ink-700 hover:border-ink-300",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {mode !== "none" && (
            <div className="grid grid-cols-2 gap-5">
              <Field label={mode === "fixed" ? "Fine for each late voucher" : "Fine for each day late"}>
                <MoneyInput value={amount} onChange={(v) => sync("late_fee_amount", v, setAmount)} />
              </Field>
              <Field label="Highest fine for one voucher" hint="Leave 0 for no limit.">
                <MoneyInput value={max} onChange={(v) => sync("late_fee_max", v, setMax)} />
              </Field>
            </div>
          )}
          {mode !== "none" && toMinor(amount) > 0 && (
            <p className="text-sm text-ink-500">
              Example: a voucher paid 10 days late gets a fine of{" "}
              <b className="text-ink-800">
                {money(mode === "fixed" ? toMinor(amount) : Math.min(toMinor(amount) * 10, toMinor(max) > 0 ? toMinor(max) : Infinity))}
              </b>
              .
            </p>
          )}
        </div>
      </Card>
      <Card title="Receipts">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ["half", "A4 paper, two copies", "A parent copy and a school copy on one sheet."],
                ["thermal", "Small receipt printer", "80 mm roll printers used at counters."],
              ] as const
            ).map(([v, title, text]) => (
              <button
                key={v}
                type="button"
                onClick={() => f.set("receipt_size", v)}
                className={cn(
                  "rounded-xl border p-3.5 text-left transition-colors",
                  f.values.receipt_size === v ? "border-brand-400 bg-brand-50/60 ring-1 ring-brand-200" : "border-ink-200 hover:border-ink-300",
                )}
              >
                <p className="text-sm font-medium text-ink-900">{title}</p>
                <p className="mt-0.5 text-xs text-ink-500">{text}</p>
              </button>
            ))}
          </div>
          <Field label="Message at the bottom of receipts">
            <Input value={f.values.receipt_footer} onChange={(e) => f.set("receipt_footer", e.target.value)} />
          </Field>
        </div>
      </Card>
      {f.bar()}
    </div>
  );
}

// ---------------------------------------------------------------- reminders

function RemindersTab() {
  const { settings, campus } = useApp();
  const f = useSettingsForm(["reminder_template", "phone_country_code"]);
  const tokens: [string, string][] = [
    ["{guardian}", "Father / guardian name"],
    ["{student}", "Student name"],
    ["{class}", "Class"],
    ["{amount}", "Amount still due"],
    ["{school}", "School name"],
    ["{campus}", "Campus name"],
  ];
  const preview = useMemo(
    () =>
      fillTemplate(f.values.reminder_template ?? "", {
        guardian: "Imran Khan",
        student: "Ayesha Khan",
        class: "Class 3 A",
        amount: money(550000),
        school: settings.school_name ?? "",
        campus: campus.name,
      }),
    [f.values.reminder_template, settings.school_name, campus.name],
  );
  return (
    <>
      <Card title="WhatsApp fee reminders" subtitle="Used by the reminder button on the Defaulters list and on each student's page.">
        <div className="space-y-4">
          <Field label="Message">
            <Textarea rows={4} value={f.values.reminder_template} onChange={(e) => f.set("reminder_template", e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            {tokens.map(([t, label]) => (
              <button
                key={t}
                type="button"
                title={`Add ${label}`}
                onClick={() => f.set("reminder_template", `${f.values.reminder_template ?? ""} ${t}`.trim())}
                className="rounded-full border border-ink-200 px-2.5 py-1 text-xs text-ink-600 hover:border-brand-300 hover:text-brand-700"
              >
                {label}
              </button>
            ))}
          </div>
          <div className="rounded-xl bg-[#e7f6e9] p-4">
            <p className="mb-1 text-xs font-medium text-emerald-800">Preview</p>
            <p className="text-sm leading-relaxed whitespace-pre-line text-ink-800">{preview}</p>
          </div>
          <Field label="Country code" hint="92 for Pakistan. Numbers like 0300 1234567 are sent as +92 300 1234567." className="w-64">
            <Input value={f.values.phone_country_code} onChange={(e) => f.set("phone_country_code", e.target.value.replace(/\D/g, ""))} />
          </Field>
        </div>
      </Card>
      {f.bar()}
    </>
  );
}

// ---------------------------------------------------------------- online copy (GitHub)

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-ink-100 py-3 last:border-0">
      <span className="text-sm text-ink-500">{label}</span>
      <span className="text-sm text-ink-800">{children}</span>
    </div>
  );
}

function OnlineTab() {
  const { cloud, can, refreshStatus, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const admin = can("admin");
  const [busy, setBusy] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [copies, setCopies] = useState<CloudBackup[] | null>(null);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await refreshStatus();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const s = cloud.sync;
  const statusBadge = !cloud.connected ? (
    <Badge tone="amber">Not saving online</Badge>
  ) : s.state === "reauth" ? (
    <Badge tone="red">Token needs replacing</Badge>
  ) : s.state === "offline" ? (
    <Badge tone="amber">No internet</Badge>
  ) : s.state === "error" ? (
    <Badge tone="red">Problem</Badge>
  ) : (
    <Badge tone="green">Working</Badge>
  );
  const tokenText =
    cloud.source === "saved" ? `Entered on this computer (${cloud.tokenHint})` : cloud.source === "built-in" ? `Built into the app (${cloud.tokenHint})` : "None";
  const recent = (copies ?? []).filter((c) => c.kind === "recent");
  const daily = (copies ?? []).filter((c) => c.kind === "daily");
  const copyLabel = (c: CloudBackup, i: number) =>
    c.kind === "recent" ? (i === 0 ? "Current copy" : "Previous copy") : `Copy of ${c.name.replace("daily-", "").replace(".db.gz", "")}`;

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex items-start gap-4">
          <span className={cn("inline-flex h-12 w-12 items-center justify-center rounded-xl", cloud.connected ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600")}>
            {cloud.connected ? <CloudCheck size={24} /> : <CloudOff size={24} />}
          </span>
          <div className="flex-1">
            <p className="text-[15px] font-semibold text-ink-900">{cloud.connected ? "Records are kept online" : "Records are only on this computer"}</p>
            <p className="mt-0.5 text-sm text-ink-500">
              {cloud.connected
                ? "Every change is saved to the school's private GitHub repository within a minute, and other computers receive it automatically."
                : "Connect to the school's online records so they are safe even if this computer breaks, and so every computer works with the same records."}
            </p>
          </div>
          {statusBadge}
        </div>
        <div className="mt-4 border-t border-ink-100 pt-1">
          <Row label="Repository">{cloud.repo || "None"}</Row>
          <Row label="Access token">{tokenText}</Row>
          {cloud.connected && (
            <>
              <Row label="Last saved online">{s.lastSyncAt ? `${timeAgo(s.lastSyncAt)} (${fmtDateTime(s.lastSyncAt)})` : "Not yet"}</Row>
              <Row label="Changes waiting">{cloud.pending ? "Yes, sending soon" : "None"}</Row>
            </>
          )}
          {s.message && <Row label="Note">{s.message}</Row>}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {cloud.connected && (
            <Button icon={RefreshCw} loading={busy === "sync"} onClick={() => run("sync", api.syncNow, "Everything is saved online.")}>
              Save online now
            </Button>
          )}
          {cloud.repoUrl && (
            <Button variant="ghost" icon={ExternalLink} onClick={() => void openUrl(cloud.repoUrl)}>
              Open on GitHub
            </Button>
          )}
          {admin && cloud.configured && !cloud.connected && (
            <Button variant="primary" loading={busy === "connect"} onClick={() => run("connect", api.cloudConnect, "Connected to the online records.")}>
              Connect
            </Button>
          )}
          {admin && (
            <Button icon={KeyRound} variant={cloud.needsReauth || !cloud.configured ? "primary" : "secondary"} onClick={() => setChanging(true)}>
              Change access token
            </Button>
          )}
          {admin && cloud.source === "saved" && cloud.hasBuiltIn && (
            <Button
              variant="ghost"
              loading={busy === "builtin"}
              onClick={async () => {
                const ok = await dialogs.confirm({
                  title: "Use the built-in access token again?",
                  message: "The token entered on this computer is removed and the one built into the app is used instead.",
                  confirmLabel: "Use built-in token",
                });
                if (ok) await run("builtin", api.cloudUseBuiltIn, "Using the built-in access token.");
              }}
            >
              Use the built-in token
            </Button>
          )}
          {admin && cloud.connected && (
            <Button
              variant="danger"
              onClick={async () => {
                const ok = await dialogs.confirm({
                  title: "Stop saving online on this computer?",
                  message: "Records stay on this computer and online, but this computer stops sending and receiving changes until Connect is pressed again.",
                  confirmLabel: "Stop",
                  tone: "danger",
                });
                if (ok) await run("disc", api.cloudDisconnect, "This computer no longer saves online.");
              }}
            >
              Stop saving online
            </Button>
          )}
        </div>
      </Card>

      {admin && cloud.connected && (
        <Card
          title="Copies kept online"
          subtitle="Recent: the current full copy and the one before it. Daily: one copy for each of the last 30 days."
          actions={
            <Button size="sm" icon={RefreshCw} loading={busy === "list"} onClick={() => run("list", async () => setCopies(await api.listCloudBackups()))}>
              {copies ? "Refresh" : "Show copies"}
            </Button>
          }
          padded={false}
        >
          {!copies ? (
            <p className="px-5 py-4 text-sm text-ink-500">Press "Show copies" to see them.</p>
          ) : copies.length === 0 ? (
            <EmptyState title="No copies yet" text="The first ones are made with the next save." />
          ) : (
            [...recent, ...daily].map((c) => (
              <div key={c.id} className="flex items-center gap-4 border-b border-ink-100 px-5 py-3 last:border-0">
                <ShieldCheck size={17} className={c.kind === "recent" ? "text-emerald-600" : "text-ink-400"} />
                <span className="flex-1 text-sm text-ink-700">{copyLabel(c, c.kind === "recent" ? recent.indexOf(c) : daily.indexOf(c))}</span>
                <span className="text-xs text-ink-400">{c.createdAt ? fmtDateTime(Date.parse(c.createdAt)) : ""}</span>
                <Button
                  size="sm"
                  icon={RotateCcw}
                  onClick={async () => {
                    const what = copyLabel(c, c.kind === "recent" ? recent.indexOf(c) : daily.indexOf(c)).toLowerCase();
                    const ok = await confirmRestore(dialogs, what);
                    if (ok)
                      await run(
                        "restore",
                        async () => {
                          await api.restoreCloudBackup(c.id);
                          bumpData();
                        },
                        "The copy has been restored.",
                      );
                  }}
                >
                  Restore
                </Button>
              </div>
            ))
          )}
        </Card>
      )}

      <Modal open={changing} onClose={() => setChanging(false)} title="Change access token" size="md">
        <p className="mb-4 text-sm leading-relaxed text-ink-600">
          The new token is checked first, then saved on this computer and used from now on, also after the computer restarts. It stays until it is
          changed again or the app is uninstalled. Other computers keep their own token.
        </p>
        <CloudLinkForm
          initialRepo={cloud.repo}
          submitLabel="Check and save"
          onSaved={async () => {
            setChanging(false);
            toast.success("The new access token is saved and working.");
            await refreshStatus();
          }}
        />
      </Modal>
    </div>
  );
}

async function confirmRestore(dialogs: ReturnType<typeof useDialogs>, what: string) {
  const typed = await dialogs.ask({
    title: "Restore this copy?",
    message: (
      <>
        All records on every computer and online will go back to <b>{what}</b>. Anything entered after that will be removed. A safety copy of
        today's records is kept on this computer first.
        <br />
        <br />
        To confirm, type <b>RESTORE</b> below.
      </>
    ),
    label: "Type RESTORE",
    confirmLabel: "Restore",
    tone: "danger",
  });
  return typed?.toUpperCase() === "RESTORE";
}

// ---------------------------------------------------------------- backups

function BackupsTab() {
  const { can, bumpData, refreshStatus } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const admin = can("admin");
  const { data, loading, reload } = useLoad(() => api.backupInfo());
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await reload();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (path: string, label: string) => {
    if (!(await confirmRestore(dialogs, label))) return;
    await run(
      "restore",
      async () => {
        await api.backupRestore(path);
        bumpData();
        await refreshStatus();
      },
      "The backup has been restored.",
    );
  };

  if (loading && !data) return <LoadingBlock />;
  const backups = data?.backups ?? [];
  const latest = backups.find((b) => b.kind === "latest");
  const daily = backups.filter((b) => b.kind === "daily");
  const safety = backups.filter((b) => b.kind === "safety");
  const kb = (b: LocalBackup) => `${Math.max(1, Math.round(b.size / 1024))} KB`;

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex items-start gap-4">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <ShieldCheck size={24} />
          </span>
          <div className="flex-1 text-sm leading-relaxed text-ink-600">
            <p className="text-[15px] font-semibold text-ink-900">Your records are backed up automatically</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <b>Latest copy:</b> updated a few minutes after every change and when the app is closed.
              </li>
              <li>
                <b>Daily copies:</b> one copy each day, made the first time the app opens that day. The last 30 days are kept, so a copy from yesterday is
                always available.
              </li>
              <li>
                <b>Online:</b> the current and previous full copy, plus one copy each day for 30 days (see the Online copy tab).
              </li>
            </ul>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button icon={ShieldCheck} loading={busy === "now"} onClick={() => run("now", api.backupNow, "Backup made.")}>
            Make a backup now
          </Button>
          <Button
            icon={Download}
            onClick={async () => {
              const path = await save({ defaultPath: `Smart School fees backup ${fileStamp()}.db`, filters: [{ name: "Backup file", extensions: ["db"] }] });
              if (path) await run("export", () => api.backupExport(path), "Backup file saved.");
            }}
          >
            Save a backup file
          </Button>
          {admin && (
            <Button
              variant="danger"
              icon={RotateCcw}
              onClick={async () => {
                const path = await open({ filters: [{ name: "Backup file", extensions: ["db", "gz"] }] });
                if (typeof path === "string") await restore(path, path.split(/[\\/]/).pop() ?? "this file");
              }}
            >
              Restore from a file
            </Button>
          )}
        </div>
      </Card>

      {admin && (
        <Card title="Extra copy on a USB or another drive" subtitle="Optional. The latest and daily copies are also saved to this folder.">
          <div className="flex items-center gap-3">
            <div className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 text-sm text-ink-700">
              <HardDrive size={16} className="text-ink-400" />
              {data?.extraFolder || <span className="text-ink-400">No extra folder chosen</span>}
            </div>
            <Button
              icon={FolderOpen}
              loading={busy === "folder"}
              onClick={async () => {
                const dir = await open({ directory: true });
                if (typeof dir === "string") await run("folder", () => api.setBackupFolder(dir), "Extra backup folder saved.");
              }}
            >
              Choose folder
            </Button>
            {data?.extraFolder && (
              <Button variant="ghost" onClick={() => run("folder", () => api.setBackupFolder(""), "Extra backup folder removed.")}>
                Stop
              </Button>
            )}
          </div>
        </Card>
      )}

      <Card title="Copies on this computer" padded={false}>
        {backups.length === 0 ? (
          <EmptyState title="No copies yet" text="The first copies are made a few minutes after the app starts." />
        ) : (
          <>
            {[latest, ...daily, ...safety].filter(Boolean).map((b) => {
              const item = b!;
              const label = item.kind === "latest" ? "Latest copy" : item.kind === "daily" ? "Daily copy" : "Safety copy before a restore";
              return (
                <div key={item.path} className="flex items-center gap-4 border-b border-ink-100 px-5 py-3 last:border-0">
                  <span
                    className={cn(
                      "inline-flex h-8 w-8 items-center justify-center rounded-lg",
                      item.kind === "latest" ? "bg-emerald-50 text-emerald-600" : "bg-ink-100 text-ink-500",
                    )}
                  >
                    <ShieldCheck size={16} />
                  </span>
                  <span className="flex-1">
                    <span className="block text-sm font-medium text-ink-800">{label}</span>
                    <span className="block text-xs text-ink-500">
                      {fmtDateTime(item.modifiedAt)}, {kb(item)}
                    </span>
                  </span>
                  {admin && (
                    <Button size="sm" icon={RotateCcw} onClick={() => restore(item.path, `${label.toLowerCase()} from ${fmtDateTime(item.modifiedAt)}`)}>
                      Restore
                    </Button>
                  )}
                </div>
              );
            })}
          </>
        )}
      </Card>
      {data?.dataFolder && (
        <p className="text-xs text-ink-400">
          Records on this computer are kept in{" "}
          <button className="underline hover:text-ink-600" onClick={() => void revealItemInDir(`${data.dataFolder}\\fee-data.db`)}>
            {data.dataFolder}
          </button>
          .
        </p>
      )}
      {!admin && <Notice tone="info">Only an administrator can restore backups.</Notice>}
    </div>
  );
}
