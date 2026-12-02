import { useEffect, useState } from "react";
import { Pencil, Plus, Trash2, UserCog } from "lucide-react";
import { api, errorText, type Role, type UserRow } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { fmtDate, ROLE_LABELS } from "../lib/format";
import {
  Avatar,
  Badge,
  Button,
  Card,
  cn,
  DataTable,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  Notice,
  PageHeader,
  Select,
  Switch,
  useDialogs,
  useToast,
} from "../components/ui";

const ROLE_HELP: Record<Role, string> = {
  admin: "Can do everything, including fee amounts, settings, staff accounts, cancelling receipts and restoring backups.",
  accountant: "Collects fees, prints receipts and vouchers, adds students and expenses. Cannot cancel receipts or change settings.",
  viewer: "Can look at everything and print reports, but cannot change anything. Good for the CEO or an auditor.",
};

export function UsersPage() {
  const { user, campuses, bumpData } = useApp();
  const toast = useToast();
  const dialogs = useDialogs();
  const { data, loading } = useLoad(() => api.listUsers());
  const [editing, setEditing] = useState<Partial<UserRow> | null>(null);
  const campusName = (id: string) => (id ? campuses.find((c) => c.id === id)?.name ?? "Unknown campus" : "All campuses");

  if (user.homeCampus) {
    return (
      <>
        <PageHeader title="Staff accounts" />
        <Notice tone="info">Only an administrator for all campuses can manage staff accounts.</Notice>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Staff accounts"
        subtitle="Everyone who uses the app has their own account, so every payment shows who received it."
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setEditing({ role: "accountant", active: true, campusId: campuses[0]?.id ?? "" })}>
            Add staff member
          </Button>
        }
      />
      <Card padded={false}>
        <DataTable
          loading={loading}
          rows={data ?? []}
          rowKey={(r) => r.id}
          onRowClick={(r) => setEditing(r)}
          empty={<EmptyState icon={UserCog} title="No staff accounts" />}
          columns={[
            {
              key: "name",
              header: "Name",
              sortValue: (r) => r.fullName,
              cell: (r) => (
                <span className="flex items-center gap-3">
                  <Avatar name={r.fullName} />
                  <span>
                    <span className="block font-medium text-ink-900">
                      {r.fullName}
                      {r.id === user.id && <span className="ml-2 text-xs font-normal text-ink-400">(you)</span>}
                    </span>
                    <span className="block text-xs text-ink-500">Username: {r.username}</span>
                  </span>
                </span>
              ),
            },
            { key: "role", header: "Role", cell: (r) => <Badge tone={r.role === "admin" ? "red" : r.role === "accountant" ? "blue" : "gray"}>{ROLE_LABELS[r.role]}</Badge> },
            { key: "campus", header: "Campus", cell: (r) => campusName(r.campusId) },
            { key: "status", header: "Status", cell: (r) => (r.active ? <Badge tone="green">Can sign in</Badge> : <Badge>Switched off</Badge>) },
            { key: "since", header: "Added", cell: (r) => fmtDate(new Date(r.createdAt).toISOString().slice(0, 10)) },
            {
              key: "actions",
              header: "",
              align: "right",
              width: "90px",
              cell: (r) => (
                <span className="flex justify-end gap-1">
                  <IconButton icon={Pencil} label="Edit" onClick={() => setEditing(r)} />
                  {r.id !== user.id && (
                    <IconButton
                      icon={Trash2}
                      label="Remove"
                      tone="danger"
                      onClick={async () => {
                        const ok = await dialogs.confirm({
                          title: `Remove ${r.fullName}?`,
                          message: "They will no longer be able to sign in. Payments they received keep their name.",
                          confirmLabel: "Remove account",
                          tone: "danger",
                        });
                        if (!ok) return;
                        try {
                          await api.deleteUser(r.id);
                          toast.success("Account removed.");
                          bumpData();
                        } catch (e) {
                          toast.error(errorText(e));
                        }
                      }}
                    />
                  )}
                </span>
              ),
            },
          ]}
        />
      </Card>
      <UserModal value={editing} onClose={() => setEditing(null)} onSaved={bumpData} />
    </>
  );
}

function UserModal({ value, onClose, onSaved }: { value: Partial<UserRow> | null; onClose: () => void; onSaved: () => void }) {
  const { campuses } = useApp();
  const toast = useToast();
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Role>("accountant");
  const [campusId, setCampusId] = useState("");
  const [active, setActive] = useState(true);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const isNew = !value?.id;
  useEffect(() => {
    if (value) {
      setFullName(value.fullName ?? "");
      setUsername(value.username ?? "");
      setRole(value.role ?? "accountant");
      setCampusId(value.campusId ?? "");
      setActive(value.active ?? true);
      setPassword("");
    }
  }, [value]);
  return (
    <Modal
      open={!!value}
      onClose={onClose}
      title={isNew ? "Add staff member" : `Edit ${value?.fullName}`}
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
                await api.saveUser({ id: value?.id, fullName, username, role, campusId, active, password: password || undefined });
                toast.success(isNew ? "Account created." : "Account saved.");
                onSaved();
                onClose();
              } catch (e) {
                toast.error(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {isNew ? "Create account" : "Save"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Full name" required>
            <Input autoFocus value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          <Field label="Username" required hint="Used to sign in.">
            <Input value={username} onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))} />
          </Field>
        </div>
        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-700">Role</p>
          <div className="grid gap-2">
            {(["accountant", "viewer", "admin"] as Role[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  role === r ? "border-brand-400 bg-brand-50/60 ring-1 ring-brand-200" : "border-ink-200 hover:border-ink-300",
                )}
              >
                <p className="text-sm font-medium text-ink-900">{ROLE_LABELS[r]}</p>
                <p className="mt-0.5 text-xs text-ink-500">{ROLE_HELP[r]}</p>
              </button>
            ))}
          </div>
        </div>
        <Field label="Campus" hint="Staff limited to one campus cannot open the other campus.">
          <Select value={campusId} onChange={(e) => setCampusId(e.target.value)}>
            <option value="">All campuses</option>
            {campuses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} only
              </option>
            ))}
          </Select>
        </Field>
        <Field label={isNew ? "Password" : "New password"} required={isNew} hint={isNew ? "At least 6 characters. Give it to the staff member privately." : "Leave empty to keep the current password."}>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {!isNew && <Switch checked={active} onChange={setActive} label="Can sign in" hint="Switch off when someone leaves. Their name stays on old receipts." />}
      </div>
    </Modal>
  );
}
