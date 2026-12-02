// Saves fee challans as PDF files, one file per student per month, in folders by campus, month and class:
// <folder>/<school> fee challans/<campus>/<YYYY-MM Month>/<class>/<admission no> <student name>.pdf
import { useEffect, useRef, useState, type ReactNode } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { CheckCircle2, FileDown, FolderOpen, Search, X } from "lucide-react";
import { api, errorText, type VoucherDoc } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { buildChallanPdf, bytesToBase64, loadChallanLogo } from "../lib/challanPdf";
import { addMonths, currentPeriod, MONTH_NAMES, periodLong } from "../lib/format";
import { StudentPicker } from "./StudentPicker";
import { Button, cn, Field, Input, Modal, Notice, Select } from "./ui";

export type ChallanScope =
  | { kind: "student"; studentId: string; studentName: string }
  | { kind: "class"; classId: string }
  | { kind: "campus" }
  | { kind: "all-campuses" };

type Kind = ChallanScope["kind"];

const BATCH = 50;
const PARALLEL_SAVES = 4;

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${n === 1 ? word : `${word}s`}`;

/** A name Windows accepts for a file or folder. */
function cleanName(text: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  let t = (text ?? "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "").replace(/\s+/g, " ").trim();
  if (t.length > 90) t = t.slice(0, 90).trim();
  t = t.replace(/[. ]+$/, "");
  if (!t) t = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(t)) t = `${t} files`;
  return t;
}

function joinPath(folder: string, ...parts: string[]): string {
  const sep = folder.includes("/") && !folder.includes("\\") ? "/" : "\\";
  return [folder.replace(/[\\/]+$/, ""), ...parts].join(sep);
}

/** "2026-11 November" */
const monthFolder = (period: string) => {
  const m = Number(period.slice(5, 7));
  return m ? `${period} ${MONTH_NAMES[m - 1]}` : period || "No month";
};

export function ChallanExportModal(props: {
  open: boolean;
  onClose: () => void;
  /** Who to make challans for; the user can change it in the window. */
  initialScope?: ChallanScope;
  /** First month, YYYY-MM. */
  initialPeriod?: string;
  /** How many months from initialPeriod (1 to 12). */
  initialMonths?: number;
  /** Save exactly these fee vouchers (for example the ones just made) instead of choosing who and which months. */
  invoiceIds?: string[];
}) {
  if (!props.open) return null;
  return <ExportWindow {...props} />;
}

interface Found {
  ids: string[];
  months: { period: string; count: number }[];
}

interface Progress {
  done: number;
  total: number;
  saved: number;
  skipped: number;
}

interface Failure {
  name: string;
  reason: string;
}

function ExportWindow({
  onClose,
  initialScope,
  initialPeriod,
  initialMonths,
  invoiceIds,
}: {
  onClose: () => void;
  initialScope?: ChallanScope;
  initialPeriod?: string;
  initialMonths?: number;
  invoiceIds?: string[];
}) {
  const { user, campus, settings } = useApp();
  const allowAll = !user.homeCampus;
  const classes = useLoad(() => api.listClasses(), []);
  const fixed = !!invoiceIds;

  const startKind: Kind = initialScope?.kind === "all-campuses" && !allowAll ? "campus" : (initialScope?.kind ?? "campus");
  const [kind, setKind] = useState<Kind>(startKind);
  const [student, setStudent] = useState<{ id: string; name: string } | null>(
    initialScope?.kind === "student" ? { id: initialScope.studentId, name: initialScope.studentName } : null,
  );
  const [classId, setClassId] = useState(initialScope?.kind === "class" ? initialScope.classId : "");
  const [period, setPeriod] = useState(initialPeriod || currentPeriod());
  const [months, setMonths] = useState(Math.min(12, Math.max(1, initialMonths ?? 1)));
  const [folder, setFolder] = useState("");
  const [step, setStep] = useState<"form" | "found" | "saving" | "done">("form");
  const [found, setFound] = useState<Found | null>(null);
  const [progress, setProgress] = useState<Progress>({ done: 0, total: 0, saved: 0, skipped: 0 });
  const [failures, setFailures] = useState<Failure[]>([]);
  const [firstFile, setFirstFile] = useState("");
  const [stopped, setStopped] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cancel = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      cancel.current = true;
    };
  }, []);

  const school = settings.school_name || "The Smart School";
  const rootName = cleanName(`${school} fee challans`, "Fee challans");
  const root = folder ? joinPath(folder, rootName) : "";
  const lastPeriod = addMonths(period, months - 1);
  const monthText = months === 1 ? periodLong(period) : `${periodLong(period)} to ${periodLong(lastPeriod)}`;
  const className = classes.data?.find((c) => c.id === classId)?.name ?? "";
  const whoText =
    kind === "student" ? (student?.name ?? "One student") : kind === "class" ? className || "One class" : kind === "campus" ? campus.name || "This campus" : "All campuses";

  const kinds: [Kind, string][] = [
    ["student", "One student"],
    ["class", "One class"],
    ["campus", campus.name ? `Whole campus (${campus.name})` : "Whole campus"],
  ];
  if (allowAll) kinds.push(["all-campuses", "All campuses"]);

  const chooseFolder = async () => {
    try {
      const dir = await openDialog({ directory: true, title: "Choose where to save the fee challans" });
      if (typeof dir === "string") {
        setFolder(dir);
        setErr(null);
      }
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const find = async () => {
    setErr(null);
    if (!folder) return setErr("Please choose the folder to save the challans in.");
    if (fixed) {
      setFound({ ids: invoiceIds ?? [], months: [] });
      setStep("found");
      return;
    }
    if (kind === "student" && !student) return setErr("Please choose the student.");
    if (kind === "class" && !classId) return setErr("Please choose the class.");
    if (!/^\d{4}-\d{2}$/.test(period)) return setErr("Please choose the first month.");
    setBusy(true);
    try {
      const ids: string[] = [];
      const per: Found["months"] = [];
      for (let i = 0; i < months; i++) {
        const p = addMonths(period, i);
        const rows = await api.listInvoices({
          period: p,
          classId: kind === "class" ? classId : undefined,
          studentId: kind === "student" ? student?.id : undefined,
          allCampuses: kind === "all-campuses" || undefined,
        });
        for (const r of rows) ids.push(r.id);
        per.push({ period: p, count: rows.length });
      }
      setFound({ ids, months: per });
      setStep("found");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const run = async (ids: string[]) => {
    cancel.current = false;
    setStopped(false);
    setStopping(false);
    setFailures([]);
    setFirstFile("");
    setStep("saving");
    const p: Progress = { done: 0, total: ids.length, saved: 0, skipped: 0 };
    const fails: Failure[] = [];
    let first = "";
    let shownAt = 0;
    const show = (force = false) => {
      const now = performance.now();
      if (!force && now - shownAt < 120) return;
      shownAt = now;
      if (alive.current) setProgress({ ...p });
    };
    show(true);

    let logo: Uint8Array;
    try {
      logo = await loadChallanLogo();
    } catch {
      logo = new Uint8Array();
    }

    const used = new Set<string>();
    const pathFor = (d: VoucherDoc) => {
      const inv = d.invoice;
      const dir = joinPath(
        root,
        cleanName(d.campus?.name ?? "", "Campus"),
        cleanName(monthFolder(inv.period), "No month"),
        cleanName(inv.className || "", "No class"),
      );
      const base = cleanName(`${d.student.admissionNo || inv.admissionNo} ${d.student.name || inv.studentName}`, inv.number || "Fee challan");
      let file = joinPath(dir, `${base}.pdf`);
      // A second voucher for the same student and month (an extra charge voucher) gets its number added.
      if (used.has(file.toLowerCase())) file = joinPath(dir, `${cleanName(`${base} ${inv.number}`, inv.number)}.pdf`);
      used.add(file.toLowerCase());
      return file;
    };

    const pending = new Set<Promise<void>>();
    let lastYield = performance.now();
    for (let i = 0; i < ids.length && !cancel.current; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      let docs: VoucherDoc[];
      try {
        docs = await api.voucherDocs(batch);
      } catch (e) {
        fails.push({ name: `Fee vouchers ${count(i + 1)} to ${count(i + batch.length)}`, reason: errorText(e) });
        p.done += batch.length;
        show();
        continue;
      }
      // Vouchers deleted since the list was made are not returned.
      p.skipped += batch.length - docs.length;
      p.done += batch.length - docs.length;
      for (const d of docs) {
        if (cancel.current) break;
        const name = `${d.invoice.studentName || d.student.name}, ${periodLong(d.invoice.period)} (voucher ${d.invoice.number})`;
        try {
          const path = pathFor(d);
          const data = bytesToBase64(await buildChallanPdf(d, { school, settings, logo }));
          const job: Promise<void> = api
            .savePdfFile(path, data)
            .then(
              () => {
                p.saved++;
                if (!first) first = path;
              },
              (e) => {
                fails.push({ name, reason: errorText(e) });
              },
            )
            .finally(() => {
              pending.delete(job);
              p.done++;
              show();
            });
          pending.add(job);
          if (pending.size >= PARALLEL_SAVES) await Promise.race(pending);
        } catch (e) {
          fails.push({ name, reason: errorText(e) });
          p.done++;
        }
        // Let the window redraw now and then.
        if (performance.now() - lastYield > 60) {
          await new Promise((r) => setTimeout(r, 0));
          lastYield = performance.now();
        }
      }
    }
    await Promise.all(pending);
    if (!alive.current) return;
    setStopped(cancel.current && p.done < p.total);
    show(true);
    setFailures(fails);
    setFirstFile(first);
    setStep("done");
  };

  const total = found?.ids.length ?? 0;
  const emptyMonths = found?.months.filter((m) => m.count === 0) ?? [];
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  let footer: ReactNode;
  if (step === "form") {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" icon={Search} loading={busy} onClick={() => void find()}>
          {fixed ? "Next" : "Find fee vouchers"}
        </Button>
      </>
    );
  } else if (step === "found") {
    footer = (
      <>
        <Button variant="ghost" onClick={() => setStep("form")}>
          Back
        </Button>
        <Button variant="primary" icon={FileDown} disabled={!total} onClick={() => void run(found?.ids ?? [])}>
          {total ? `Save ${plural(total, "PDF file")}` : "Save PDF files"}
        </Button>
      </>
    );
  } else if (step === "saving") {
    footer = (
      <Button
        variant="danger"
        icon={X}
        loading={stopping}
        onClick={() => {
          cancel.current = true;
          setStopping(true);
        }}
      >
        Cancel
      </Button>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {firstFile && (
          <Button variant="primary" icon={FolderOpen} onClick={() => void revealItemInDir(firstFile).catch(() => undefined)}>
            Open folder
          </Button>
        )}
      </>
    );
  }

  return (
    <Modal
      open
      onClose={() => step !== "saving" && !busy && onClose()}
      dismissable={step !== "saving"}
      title="Save challans as PDF"
      subtitle={
        step === "form"
          ? "One PDF file for each student and month, with the bank, school and parent copies."
          : fixed
            ? plural(invoiceIds?.length ?? 0, "fee voucher")
            : `${whoText}, ${monthText}`
      }
      size="md"
      footer={footer}
    >
      {step === "form" && (
        <div className="space-y-5">
          {fixed ? (
            <Notice tone="info" title={`${plural(invoiceIds?.length ?? 0, "fee voucher")} to save`}>
              The fee vouchers you just made. Choose a folder and they are saved as PDF files, sorted into folders by campus, month and class.
            </Notice>
          ) : (
            <>
              <div>
                <p className="mb-1.5 text-[13px] font-medium text-ink-700">Challans for</p>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Challans for">
                  {kinds.map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={kind === v}
                      aria-label={`Challans for ${label.toLowerCase()}`}
                      onClick={() => {
                        setKind(v);
                        setErr(null);
                      }}
                      className={cn(
                        "rounded-lg border px-3.5 py-1.5 text-sm font-medium transition-colors",
                        kind === v ? "border-brand-300 bg-brand-50 text-brand-700" : "border-ink-200 bg-white text-ink-600 hover:border-ink-300 hover:text-ink-800",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {kind === "student" &&
                (student ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-ink-200 px-4 py-2.5">
                    <span className="text-sm font-medium text-ink-900">{student.name}</span>
                    <Button size="sm" variant="ghost" aria-label="Choose another student for the challans" onClick={() => setStudent(null)}>
                      Change
                    </Button>
                  </div>
                ) : (
                  <div>
                    <p className="mb-1.5 text-[13px] font-medium text-ink-700">Student</p>
                    <StudentPicker includeInactive onPick={(s) => setStudent({ id: s.id, name: s.name })} />
                  </div>
                ))}

              {kind === "class" && (
                <Field label="Class" required>
                  <Select aria-label="Class for the challans" value={classId} onChange={(e) => setClassId(e.target.value)}>
                    <option value="">Choose a class</option>
                    {(classes.data ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}

              <div className="grid grid-cols-2 gap-3">
                <Field label="First month" required>
                  <Input type="month" aria-label="First month of the challans" value={period} onChange={(e) => setPeriod(e.target.value)} />
                </Field>
                <Field label="Number of months">
                  <Select aria-label="Number of months of challans" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                    {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n === 1 ? "1 month" : `${n} months`}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {months > 1 && /^\d{4}-\d{2}$/.test(period) && <p className="-mt-2 text-xs text-ink-500">{monthText}</p>}
            </>
          )}

          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-700">
              Save in folder<span className="ml-0.5 text-brand-600">*</span>
            </p>
            <div className="flex items-center gap-2">
              <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-ink-200 bg-ink-50 px-3 text-sm text-ink-700">
                <FolderOpen size={16} className="shrink-0 text-ink-400" />
                <span className="truncate">{folder || <span className="text-ink-400">No folder chosen</span>}</span>
              </div>
              <Button icon={FolderOpen} aria-label="Choose the folder for the challans" onClick={() => void chooseFolder()}>
                Choose folder
              </Button>
            </div>
            {folder && <p className="mt-1.5 truncate text-xs text-ink-500">A folder "{rootName}" is made inside it.</p>}
          </div>

          {err && <Notice tone="error">{err}</Notice>}
        </div>
      )}

      {step === "found" && found && (
        <div className="space-y-4">
          {total === 0 ? (
            <Notice tone="warning" title="No fee vouchers found">
              No fee vouchers have been made for {whoText}, {monthText} yet. Please make them first with "Make monthly vouchers" on the Fee vouchers screen,
              then save the challans.
            </Notice>
          ) : (
            <Notice tone="info" title={`${plural(total, "fee voucher")} found`}>
              Each one is saved as its own PDF file. This can take a while for a whole campus; you can keep the window open and cancel at any time.
            </Notice>
          )}
          {found.months.length > 1 && (
            <dl className="divide-y divide-ink-100 rounded-xl border border-ink-200 text-sm">
              {found.months.map((m) => (
                <div key={m.period} className="flex items-center justify-between gap-4 px-4 py-2">
                  <dt className="text-ink-600">{periodLong(m.period)}</dt>
                  <dd className={cn("num", m.count ? "font-medium text-ink-900" : "text-ink-400")}>{m.count ? plural(m.count, "fee voucher") : "None made yet"}</dd>
                </div>
              ))}
            </dl>
          )}
          {total > 0 && emptyMonths.length > 0 && (
            <p className="text-sm text-ink-600">
              No fee vouchers yet for {emptyMonths.map((m) => periodLong(m.period)).join(", ")}. Make them first if you need challans for{" "}
              {emptyMonths.length === 1 ? "that month" : "those months"}.
            </p>
          )}
          {total > 0 && (
            <div className="rounded-xl bg-ink-50 px-4 py-3 text-xs text-ink-600">
              <p className="font-medium text-ink-700">Where the files go</p>
              <p className="mt-1 break-all">{joinPath(root, "<campus>", "<month>", "<class>", "<admission no> <student name>.pdf")}</p>
            </div>
          )}
        </div>
      )}

      {step === "saving" && (
        <div className="py-4">
          <p className="text-sm font-medium text-ink-900">
            {stopping ? "Stopping, finishing the files being saved now" : `Saving ${count(progress.done)} of ${count(progress.total)}`}
          </p>
          <div
            className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-ink-100"
            role="progressbar"
            aria-label="Challans saved"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
          >
            <div className="h-full rounded-full bg-brand-600 transition-[width] duration-200" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 text-xs text-ink-500">
            {pct}% done. Please keep this window open. The files go into {root}.
          </p>
        </div>
      )}

      {step === "done" && (
        <div className="space-y-4">
          <div className="py-2 text-center">
            <span
              className={cn(
                "inline-flex h-12 w-12 items-center justify-center rounded-full",
                progress.saved ? "bg-emerald-50 text-emerald-600" : "bg-amber-50 text-amber-600",
              )}
            >
              <CheckCircle2 size={24} />
            </span>
            <p className="mt-3 text-[15px] font-semibold text-ink-900">
              {stopped ? `Stopped. ${plural(progress.saved, "challan")} saved` : `${plural(progress.saved, "challan")} saved as PDF`}
            </p>
            <p className="mt-1 text-sm break-all text-ink-500">{root}</p>
          </div>
          {stopped && (
            <Notice tone="info">
              {plural(progress.total - progress.done, "fee voucher")} {progress.total - progress.done === 1 ? "was" : "were"} not saved because you
              cancelled. Run it again to save the rest; files already saved are replaced.
            </Notice>
          )}
          {progress.skipped > 0 && (
            <p className="text-sm text-ink-600">{plural(progress.skipped, "fee voucher")} were deleted in the meantime and skipped.</p>
          )}
          {failures.length > 0 && (
            <div>
              <Notice tone="warning" title={`${plural(failures.length, "challan")} could not be saved`}>
                The others were saved. You can try again for these.
              </Notice>
              <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-ink-200 p-3 text-xs">
                {failures.slice(0, 200).map((f, i) => (
                  <li key={i}>
                    <span className="font-medium text-ink-800">{f.name}</span>
                    <span className="text-ink-500">: {f.reason}</span>
                  </li>
                ))}
                {failures.length > 200 && <li className="text-ink-500">and {count(failures.length - 200)} more</li>}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
