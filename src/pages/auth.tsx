// Screens shown before sign-in: first-time setup, sign in, forgotten password, data recovery,
// and the one-time choice when a computer with data joins online records that already have data.
import { useEffect, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CloudDownload,
  FileSpreadsheet,
  FileUp,
  HardDrive,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  School,
  Trash2,
} from "lucide-react";
import logoUrl from "../assets/logo.png";
import { api, errorText, type AppStatus, type ConnectResult, type LocalBackup, type RecoveryInfo, type SetupSummary } from "../lib/api";
import { fmtDateTime } from "../lib/format";
import { Button, Card, Checkbox, Field, IconButton, Input, Modal, Notice, Spinner, useDialogs, useToast } from "../components/ui";

function AuthFrame({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink-50 px-6 py-10">
      <div className={wide ? "w-full max-w-[720px]" : "w-full max-w-[430px]"}>
        <div className="mb-7 flex justify-center">
          <img src={logoUrl} alt="The Smart School" className="h-[86px] w-auto" draggable={false} />
        </div>
        <div className="animate-in rounded-2xl border border-ink-200 bg-white p-8 shadow-pop">{children}</div>
        <p className="mt-6 text-center text-xs text-ink-400">The Smart School Fees</p>
      </div>
    </div>
  );
}

function Heading({ title, text }: { title: string; text?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-xl font-semibold text-ink-900">{title}</h1>
      {text && <p className="mt-1.5 text-sm leading-relaxed text-ink-500">{text}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- repository and access token

/** Repository and access token for the online records. Checked before it is saved. */
export function CloudLinkForm({
  initialRepo = "",
  submitLabel = "Save and connect",
  onSaved,
}: {
  initialRepo?: string;
  submitLabel?: string;
  onSaved: (r: ConnectResult) => void | Promise<void>;
}) {
  const [repo, setRepo] = useState(initialRepo);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <Field label="Repository" hint="The private GitHub repository that keeps the records, as owner/name.">
        <Input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" />
      </Field>
      <Field label="Access token">
        <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_..." autoComplete="off" />
      </Field>
      {err && <Notice tone="error">{err}</Notice>}
      <Button
        variant="primary"
        loading={busy}
        disabled={!repo.trim() || !token.trim()}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await onSaved(await api.cloudSaveLink(repo, token));
          } catch (e) {
            setErr(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {submitLabel}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- first run

type CampusDraft = { name: string; address: string; phone: string };

type Stage =
  | { kind: "connecting" }
  | { kind: "link" }
  | { kind: "looking"; repo: string }
  | { kind: "found"; repo: string; path: string; summary: SetupSummary; fileName: string }
  | { kind: "none"; repo: string }
  | { kind: "manual"; repo: string };

const SETUP_FILE = "SmartSchoolFees-Setup.xlsx";

/**
 * First start on a computer: connect to the school's online records (with the token built into
 * the app, or one typed here). If they already hold the school's records they are brought in;
 * otherwise the app looks for SmartSchoolFees-Setup.xlsx in the repository and loads the school from it.
 */
export function Welcome({ status, onDone }: { status: AppStatus; onDone: () => Promise<void> }) {
  const [stage, setStage] = useState<Stage>(status.cloud.configured ? { kind: "connecting" } : { kind: "link" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const lookForFile = async (repo: string) => {
    setErr(null);
    setStage({ kind: "looking", repo });
    try {
      const f = await api.cloudFindSetupFile();
      if (!f) {
        setStage({ kind: "none", repo });
        return;
      }
      const path = await api.cloudFetchSetupFile(f.path);
      const summary = await api.inspectSetupFile(path);
      setStage({ kind: "found", repo, path, summary, fileName: f.name });
    } catch (e) {
      setErr(errorText(e));
      setStage({ kind: "none", repo });
    }
  };

  const afterConnect = async (r: ConnectResult) => {
    if (r.adopted) {
      await onDone();
      return;
    }
    await lookForFile(r.repo);
  };

  const connect = async () => {
    setErr(null);
    setStage({ kind: "connecting" });
    try {
      await afterConnect(await api.cloudConnect());
    } catch (e) {
      setErr(errorText(e));
      setStage({ kind: "link" });
    }
  };

  useEffect(() => {
    if (status.cloud.configured) void connect();
    // Connect once when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const useLocalFile = async () => {
    setErr(null);
    const path = await open({ filters: [{ name: "Excel workbook", extensions: ["xlsx"] }], title: `Choose ${SETUP_FILE}` });
    if (typeof path !== "string") return;
    setBusy(true);
    try {
      const summary = await api.inspectSetupFile(path);
      setStage({ kind: "found", repo: "", path, summary, fileName: path.split(/[\\/]/).pop() ?? SETUP_FILE });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (stage.kind === "manual") {
    return <SetupSchool onBack={() => setStage({ kind: "none", repo: stage.repo })} onDone={() => void onDone()} />;
  }

  if (stage.kind === "found") {
    return <SetupFromFile stage={stage} onBack={() => setStage(stage.repo ? { kind: "none", repo: stage.repo } : { kind: "link" })} onDone={onDone} />;
  }

  if (stage.kind === "connecting" || stage.kind === "looking") {
    return (
      <AuthFrame>
        <div className="flex flex-col items-center py-6 text-center">
          <Spinner />
          <p className="mt-4 font-medium text-ink-900">{stage.kind === "connecting" ? "Connecting to the school's records" : "Looking for the setup file"}</p>
          <p className="mt-1 text-sm text-ink-500">
            {stage.kind === "connecting" ? "Checking the online records of the school." : `Checking ${stage.repo} for ${SETUP_FILE}.`}
          </p>
        </div>
      </AuthFrame>
    );
  }

  if (stage.kind === "none") {
    return (
      <AuthFrame wide>
        <Heading title="No school records online yet" text={`Connected to ${stage.repo}.`} />
        {err && (
          <div className="mb-4">
            <Notice tone="error">{err}</Notice>
          </div>
        )}
        <div className="space-y-4">
          <Card>
            <div className="flex items-start gap-4">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <FileSpreadsheet size={22} />
              </span>
              <div className="flex-1 text-sm leading-relaxed text-ink-600">
                <p className="font-medium text-ink-900">Load the school from a setup file</p>
                <p className="mt-1">
                  Upload the file named <b className="text-ink-900">{SETUP_FILE}</b> to the repository {stage.repo} on GitHub (any folder), then
                  press Check again. The app finds it by its name and loads the campuses, classes, fees and students from it.
                </p>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" icon={RefreshCw} onClick={() => void lookForFile(stage.repo)}>
                Check again
              </Button>
              <Button icon={FileUp} loading={busy} onClick={() => void useLocalFile()}>
                Use a file on this computer
              </Button>
            </div>
          </Card>
          <button
            type="button"
            onClick={() => setStage({ kind: "manual", repo: stage.repo })}
            className="group flex w-full items-center gap-4 rounded-xl border border-ink-200 p-4 text-left transition-colors hover:border-brand-300 hover:bg-brand-50/40"
          >
            <School size={20} className="text-brand-600" />
            <span className="flex-1">
              <span className="block text-sm font-medium text-ink-900">Set up the school by hand</span>
              <span className="block text-xs text-ink-500">Type the school and campus details, then add students later.</span>
            </span>
            <ArrowRight size={18} className="text-ink-300 group-hover:text-brand-600" />
          </button>
          <button type="button" onClick={() => setStage({ kind: "link" })} className="w-full text-center text-sm text-ink-500 hover:text-brand-700">
            Use a different repository or access token
          </button>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <Heading
        title="Welcome"
        text="The school's fee records are kept online in a private GitHub repository, so every computer of the school works with the same records."
      />
      {err && (
        <div className="mb-4">
          <Notice tone="error">{err}</Notice>
        </div>
      )}
      {status.cloud.configured && (
        <Button variant="primary" size="lg" icon={RefreshCw} className="mb-5 w-full" onClick={() => void connect()}>
          Try again
        </Button>
      )}
      <p className="mb-3 text-sm text-ink-600">
        {status.cloud.configured ? "Or enter a different repository and access token:" : "Enter the repository and access token you were given:"}
      </p>
      <CloudLinkForm initialRepo={status.cloud.repo} onSaved={afterConnect} />
      <button type="button" onClick={() => void useLocalFile()} className="mt-5 w-full text-center text-xs text-ink-400 hover:text-ink-700">
        No internet right now? Use a setup file from this computer
      </button>
    </AuthFrame>
  );
}

function SetupFromFile({
  stage,
  onBack,
  onDone,
}: {
  stage: Extract<Stage, { kind: "found" }>;
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const s = stage.summary;
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [showWarnings, setShowWarnings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const blocked = s.errors.length > 0;

  const load = async () => {
    setErr(null);
    if (password !== password2) return setErr("The two passwords do not match.");
    setBusy(true);
    try {
      await api.setupFromFile(stage.path, { fullName, username, password });
      toast.success(`${s.schoolName} is ready with ${s.students.toLocaleString()} students.`);
      await onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame wide>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-800">
        <ArrowLeft size={15} /> Back
      </button>
      <Heading
        title={blocked ? "The setup file needs fixing" : "Found the setup file"}
        text={
          <>
            <b className="text-ink-800">{stage.fileName}</b>
            {stage.repo ? ` in the school's repository ${stage.repo}` : " on this computer"}.
          </>
        }
      />
      <div className="space-y-5">
        <div className="rounded-xl border border-ink-200">
          <div className="flex items-center justify-between border-b border-ink-100 px-5 py-3">
            <span className="font-medium text-ink-900">{s.schoolName}</span>
            <span className="text-sm text-ink-500">
              {s.students.toLocaleString()} students, {s.feeTypes} fee types
            </span>
          </div>
          {s.campuses.map((c) => (
            <div key={c.name} className="flex items-center gap-3 border-b border-ink-100 px-5 py-2.5 text-sm last:border-0">
              <Building2 size={16} className="text-brand-600" />
              <span className="flex-1 text-ink-800">{c.name}</span>
              <span className="text-ink-500">
                {c.classes} classes, {c.students.toLocaleString()} students, {c.bankAccounts} bank {c.bankAccounts === 1 ? "account" : "accounts"}
              </span>
            </div>
          ))}
          {(s.voucherMonths || s.payments > 0 || s.expenses > 0 || s.staff > 0) && (
            <div className="space-y-1 border-t border-ink-100 bg-ink-50/60 px-5 py-3 text-sm text-ink-600">
              {s.voucherMonths && <p>Fee vouchers will be made for {s.voucherMonths}.</p>}
              {(s.payments > 0 || s.expenses > 0) && (
                <p>
                  Earlier records: {s.payments.toLocaleString()} {s.payments === 1 ? "payment" : "payments"}, {s.expenses.toLocaleString()}{" "}
                  {s.expenses === 1 ? "expense" : "expenses"}.
                </p>
              )}
              {s.staff > 0 && (
                <p>
                  {s.staff} staff {s.staff === 1 ? "account" : "accounts"}.
                </p>
              )}
            </div>
          )}
        </div>
        {s.errors.length > 0 && (
          <Notice tone="error" title="Please fix these in the file, upload it again and check again">
            <ul className="mt-1 list-disc pl-5">
              {s.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </Notice>
        )}
        {s.warnings.length > 0 && (
          <Notice
            tone="warning"
            title={`${s.warnings.length} row${s.warnings.length === 1 ? "" : "s"} need${s.warnings.length === 1 ? "s" : ""} attention`}
            action={
              <button type="button" className="text-sm font-medium text-amber-900 underline" onClick={() => setShowWarnings((v) => !v)}>
                {showWarnings ? "Hide" : "Show"}
              </button>
            }
          >
            These rows will be skipped or adjusted. Everything else will be loaded.
            {showWarnings && (
              <ul className="mt-2 max-h-48 list-disc overflow-y-auto pl-5 text-xs">
                {s.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}
        {!blocked && (
          <>
            <div>
              <p className="mb-1 text-[13px] font-medium text-ink-700">Your administrator account</p>
              <p className="mb-3 text-xs text-ink-500">You will sign in to the app with this. {s.staff > 0 ? "Staff accounts from the file are made too." : "Other staff accounts can be added later."}</p>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Full name">
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Principal's name" />
                </Field>
                <Field label="Username" required>
                  <Input value={username} onChange={(e) => setUsername(e.target.value)} />
                </Field>
                <Field label="Password" required hint="At least 6 characters.">
                  <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
                </Field>
                <Field label="Type the password again" required>
                  <Input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
                </Field>
              </div>
            </div>
            {err && <Notice tone="error">{err}</Notice>}
            <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={() => void load()}>
              {busy ? "Loading the school" : "Load everything and continue"}
            </Button>
            {busy && (s.students > 1000 || s.payments > 0) && (
              <p className="text-center text-xs text-ink-500">This can take a minute for a large school. Please keep the app open.</p>
            )}
          </>
        )}
      </div>
    </AuthFrame>
  );
}

function SetupSchool({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const toast = useToast();
  const [school, setSchool] = useState("The Smart School");
  const [campuses, setCampuses] = useState<CampusDraft[]>([
    { name: "Jamshoro Campus", address: "House No. B-17/16, Mehran University Housing Society, Jamshoro, Hyderabad", phone: "022-2110077, 0300-2211198, 0302-8239495" },
    { name: "", address: "", phone: "" },
  ]);
  const [currency, setCurrency] = useState("Rs.");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [seed, setSeed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const update = (i: number, patch: Partial<CampusDraft>) => setCampuses((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const submit = async () => {
    setErr(null);
    if (password !== password2) return setErr("The two passwords do not match.");
    if (!campuses.some((c) => c.name.trim())) return setErr("Please enter at least one campus name.");
    setBusy(true);
    try {
      await api.setupSchool({
        schoolName: school,
        campuses: campuses.filter((c) => c.name.trim()),
        currency,
        adminFullName: fullName,
        adminUsername: username,
        adminPassword: password,
        seedDefaults: seed,
      });
      toast.success("The school is set up.");
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame wide>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-800">
        <ArrowLeft size={15} /> Back
      </button>
      <Heading title="Set up the school" text="You can change all of this later in Settings." />
      <div className="space-y-6">
        <div className="grid grid-cols-[1fr_140px] gap-4">
          <Field label="School name" required>
            <Input value={school} onChange={(e) => setSchool(e.target.value)} />
          </Field>
          <Field label="Currency">
            <Input value={currency} onChange={(e) => setCurrency(e.target.value)} />
          </Field>
        </div>

        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-700">Campuses</p>
          <div className="space-y-3">
            {campuses.map((c, i) => (
              <div key={i} className="rounded-xl border border-ink-200 bg-ink-50/50 p-4">
                <div className="mb-3 flex items-center gap-2">
                  <Building2 size={16} className="text-brand-600" />
                  <Input
                    value={c.name}
                    placeholder={i === 0 ? "Campus name" : "Second campus name"}
                    onChange={(e) => update(i, { name: e.target.value })}
                    className="font-medium"
                  />
                  {campuses.length > 1 && <IconButton icon={Trash2} label="Remove campus" tone="danger" onClick={() => setCampuses((cs) => cs.filter((_, j) => j !== i))} />}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Input value={c.address} placeholder="Address" onChange={(e) => update(i, { address: e.target.value })} />
                  <Input value={c.phone} placeholder="Phone numbers" onChange={(e) => update(i, { phone: e.target.value })} />
                </div>
              </div>
            ))}
          </div>
          <Button variant="ghost" size="sm" icon={Plus} className="mt-2" onClick={() => setCampuses((cs) => [...cs, { name: "", address: "", phone: "" }])}>
            Add another campus
          </Button>
        </div>

        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-700">Administrator account</p>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Full name">
              <Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="e.g. Principal's name" />
            </Field>
            <Field label="Username" required>
              <Input value={username} onChange={(e) => setUsername(e.target.value)} />
            </Field>
            <Field label="Password" required hint="At least 6 characters.">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Type the password again" required>
              <Input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} />
            </Field>
          </div>
        </div>

        <Checkbox checked={seed} onChange={setSeed} label="Add the usual classes (Playgroup to Class 10) and fee types to start with" />
        {err && <Notice tone="error">{err}</Notice>}
        <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={submit}>
          Set up the school
        </Button>
      </div>
    </AuthFrame>
  );
}

// ---------------------------------------------------------------- sign in

export function Login({ status, onDone }: { status: AppStatus; onDone: () => Promise<void> }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  if (forgot) return <ForgotPassword status={status} onBack={() => setForgot(false)} />;
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.login(username, password);
      await onDone();
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };
  return (
    <AuthFrame>
      <Heading title="Sign in" text={status.schoolName} />
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Username">
          <Input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </Field>
        <Field label="Password">
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </Field>
        {err && <Notice tone="error">{err}</Notice>}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!username || !password}>
          Sign in
        </Button>
      </form>
      <button type="button" onClick={() => setForgot(true)} className="mt-4 w-full text-center text-sm text-ink-500 hover:text-brand-700">
        Forgot your password?
      </button>
    </AuthFrame>
  );
}

function ForgotPassword({ status, onBack }: { status: AppStatus; onBack: () => void }) {
  const toast = useToast();
  const [names, setNames] = useState<string[] | null>(null);
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthFrame>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-800">
        <ArrowLeft size={15} /> Back to sign in
      </button>
      <Heading
        title="Reset a password"
        text={
          status.cloud.configured
            ? "To prove you are allowed, enter the school's access token for the online records."
            : "Passwords can be reset only on a computer that has the school's access token. Please ask your administrator."
        }
      />
      {err && (
        <div className="mb-4">
          <Notice tone="error">{err}</Notice>
        </div>
      )}
      {!names ? (
        status.cloud.configured && (
          <div className="space-y-4">
            <Field label="Access token">
              <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_..." autoComplete="off" />
            </Field>
            <Button
              variant="primary"
              size="lg"
              icon={KeyRound}
              className="w-full"
              loading={busy}
              disabled={!token.trim()}
              onClick={() =>
                run(async () => {
                  await api.cloudVerifyOwner(token);
                  const list = await api.resetCandidates();
                  setNames(list);
                  setUsername(list[0] ?? "");
                })
              }
            >
              Check the access token
            </Button>
          </div>
        )
      ) : (
        <div className="space-y-4">
          <Field label="Account">
            <select className="h-9 w-full rounded-lg border border-ink-200 px-3 text-sm" value={username} onChange={(e) => setUsername(e.target.value)}>
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
          <Field label="New password" hint="At least 6 characters.">
            <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </Field>
          <Field label="Type it again">
            <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </Field>
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            loading={busy}
            onClick={() =>
              run(async () => {
                if (pw !== pw2) throw "The two passwords do not match.";
                await api.resetPasswordAfterCheck(username, pw);
                toast.success("Password changed. You can sign in now.");
                onBack();
              })
            }
          >
            Save new password
          </Button>
        </div>
      )}
    </AuthFrame>
  );
}

// ---------------------------------------------------------------- recovery

export function Recovery({ onDone }: { onDone: () => Promise<void> }) {
  const dialogs = useDialogs();
  const [info, setInfo] = useState<RecoveryInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void api.recoveryInfo().then(setInfo).catch((e) => setErr(errorText(e)));
  }, []);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
      await onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  if (!info) {
    return (
      <AuthFrame>
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      </AuthFrame>
    );
  }
  const newerVersion = info.problem.includes("newer version");
  const latest = info.backups.find((b) => b.kind === "latest");
  const others = info.backups.filter((b) => b !== latest).slice(0, 8);
  const label = (b: LocalBackup) => (b.kind === "latest" ? "Latest copy" : b.kind === "daily" ? "Daily copy" : "Safety copy");
  return (
    <AuthFrame wide>
      <Heading title={newerVersion ? "Please update the app" : "Let's get your data back"} text={info.problem} />
      {newerVersion ? (
        <Notice tone="info">Install the latest version of The Smart School Fees on this computer, then open it again.</Notice>
      ) : (
        <div className="space-y-3">
          {err && <Notice tone="error">{err}</Notice>}
          {info.cloudAvailable && (
            <Card padded>
              <div className="flex items-center gap-4">
                <CloudDownload className="text-brand-600" size={22} />
                <div className="flex-1">
                  <p className="font-medium text-ink-900">Bring back the data from the online records</p>
                  <p className="text-sm text-ink-500">Recommended. The online records have everything that was saved from all computers.</p>
                </div>
                <Button variant="primary" loading={busy === "cloud"} onClick={() => run("cloud", api.recoverFromCloud)}>
                  Restore
                </Button>
              </div>
            </Card>
          )}
          {latest && (
            <Card padded>
              <div className="flex items-center gap-4">
                <HardDrive className="text-brand-600" size={22} />
                <div className="flex-1">
                  <p className="font-medium text-ink-900">Use the latest copy on this computer</p>
                  <p className="text-sm text-ink-500">Saved {fmtDateTime(latest.modifiedAt)}</p>
                </div>
                <Button variant={info.cloudAvailable ? "secondary" : "primary"} loading={busy === latest.path} onClick={() => run(latest.path, () => api.recoverFromBackup(latest.path))}>
                  Restore
                </Button>
              </div>
            </Card>
          )}
          {others.length > 0 && (
            <Card title="Older copies on this computer" padded={false}>
              {others.map((b) => (
                <div key={b.path} className="flex items-center gap-4 border-b border-ink-100 px-5 py-3 last:border-0">
                  <RotateCcw size={16} className="text-ink-400" />
                  <span className="flex-1 text-sm text-ink-700">
                    {label(b)}, {fmtDateTime(b.modifiedAt)}
                  </span>
                  <Button size="sm" loading={busy === b.path} onClick={() => run(b.path, () => api.recoverFromBackup(b.path))}>
                    Restore
                  </Button>
                </div>
              ))}
            </Card>
          )}
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              icon={FileUp}
              onClick={async () => {
                const path = await open({ filters: [{ name: "Backup file", extensions: ["db", "gz"] }] });
                if (typeof path === "string") await run("file", () => api.recoverFromBackup(path));
              }}
            >
              Restore from a backup file
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                const ok = await dialogs.confirm({
                  title: "Start with empty data?",
                  message: "Only do this if there is no backup and the school has never saved its records online. The damaged file is kept in the app folder.",
                  confirmLabel: "Start empty",
                  tone: "danger",
                });
                if (ok) await run("fresh", api.recoverStartFresh);
              }}
            >
              Start with empty data
            </Button>
          </div>
        </div>
      )}
    </AuthFrame>
  );
}

// ---------------------------------------------------------------- joining online records that already have data

export function CloudChoice({ onDone }: { onDone: () => Promise<void> }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const choose = async (mode: "cloud" | "merge") => {
    setBusy(mode);
    try {
      await api.cloudResolve(mode);
      toast.success(mode === "cloud" ? "The online records are now on this computer." : "Both sets of records will be combined.");
      await onDone();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal open onClose={() => undefined} dismissable={false} title="The online records already have fee records" size="md">
      <p className="mb-5 text-sm leading-relaxed text-ink-600">
        This computer also has its own records. Choose what to do. A copy of this computer's records is kept either way.
      </p>
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => choose("cloud")}
          className="w-full rounded-xl border-2 border-brand-200 bg-brand-50/40 p-4 text-left hover:border-brand-400"
        >
          <p className="font-medium text-ink-900">Use the online records (recommended)</p>
          <p className="mt-0.5 text-sm text-ink-500">Choose this if this computer was only used for trying the app.</p>
          {busy === "cloud" && <Spinner className="mt-2" />}
        </button>
        <button type="button" onClick={() => choose("merge")} className="w-full rounded-xl border border-ink-200 p-4 text-left hover:border-ink-300">
          <p className="font-medium text-ink-900">Combine both</p>
          <p className="mt-0.5 text-sm text-ink-500">Choose this if real fee records were entered on this computer before connecting.</p>
          {busy === "merge" && <Spinner className="mt-2" />}
        </button>
      </div>
    </Modal>
  );
}
