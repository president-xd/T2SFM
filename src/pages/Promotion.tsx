// Year-end promotion: everyone moves up to the next class, the few who failed stay back, the last
// class passes out, and the fee increase is added to each student's own fee
// (Rs 3,000 + 200 = 3,200 and Rs 4,000 + 200 = 4,200).
import { useMemo, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight, DatabaseBackup, FilePlus2, GraduationCap, Search, Users } from "lucide-react";
import { api, errorText, type ClassRow, type FeeHead, type FeeIncrement, type PromotionMove, type PromotionResult, type StudentRow } from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { money, toMinor } from "../lib/format";
import {
  Button,
  Card,
  Checkbox,
  cn,
  DataTable,
  EmptyState,
  Field,
  Input,
  LoadingBlock,
  MoneyInput,
  Notice,
  PageHeader,
  SearchBox,
  Select,
  StatCard,
  Switch,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";
import { sectionsOf } from "./Students";

/** "Moves to" value for the last class. */
const PASSED = "passed-out";

type Action = PromotionMove["action"];

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "2026-27" becomes "2027-28", "2026-2027" becomes "2027-2028", "2026" becomes "2027". Empty when unknown. */
export function nextSession(current: string | undefined): string {
  const t = (current ?? "").trim();
  const pair = t.match(/^(\d{4})(\s*[-/]\s*)(\d{2}|\d{4})$/);
  if (pair) {
    const second = pair[3]!.length === 2 ? String((Number(pair[3]) + 1) % 100).padStart(2, "0") : String(Number(pair[3]) + 1);
    return `${Number(pair[1]) + 1}${pair[2]}${second}`;
  }
  return /^\d{4}$/.test(t) ? String(Number(t) + 1) : "";
}

export function PromotionPage() {
  const { can } = useApp();
  if (!can("admin")) {
    return (
      <>
        <PageHeader title="Year-end promotion" />
        <div className="max-w-xl">
          <Notice tone="info" title="Only an administrator can do this">
            Moving students to the next class and raising fees at the end of the year is done by an administrator.
          </Notice>
        </div>
      </>
    );
  }
  return <Promotion />;
}

interface Counts {
  promote: number;
  keep: number;
  graduate: number;
  left: number;
}

function Promotion() {
  const { campus, settings, bumpData, go } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();

  const load = useLoad(async () => {
    const [classes, students, heads] = await Promise.all([api.listClasses(), api.listStudents({ status: "active" }), api.listFeeHeads()]);
    return {
      classes: [...classes].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
      students,
      heads: heads.filter((h) => h.active && h.frequency === "monthly").sort((a, b) => a.sortOrder - b.sortOrder),
    };
  }, []);

  // Step 1: who moves where.
  const [target, setTarget] = useState<Record<string, string>>({});
  const [sectionPick, setSectionPick] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [left, setLeft] = useState<Set<string>>(() => new Set());
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim().toLowerCase(), 200);
  // Step 2: fee increase.
  const [headIds, setHeadIds] = useState<string[] | null>(null);
  const [every, setEvery] = useState<Record<string, string>>({});
  const [perClass, setPerClass] = useState<Record<string, string>>({});
  const [raiseKept, setRaiseKept] = useState(false);
  const [session, setSession] = useState<string | null>(null);
  // Step 3.
  const [busy, setBusy] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<PromotionResult | null>(null);

  const classes = load.data?.classes ?? [];
  const students = load.data?.students ?? [];
  const heads = load.data?.heads ?? [];

  const byClass = useMemo(() => {
    const m = new Map<string, StudentRow[]>();
    for (const s of students) {
      const list = m.get(s.classId);
      if (list) list.push(s);
      else m.set(s.classId, [s]);
    }
    for (const list of m.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return m;
  }, [students]);
  const classById = useMemo(() => new Map(classes.map((c) => [c.id, c])), [classes]);
  const withoutClass = students.filter((s) => !classById.has(s.classId)).length;

  const defaultHeads = useMemo(() => {
    const tuition = heads.find((h) => h.name.toLowerCase().includes("tuition")) ?? heads[0];
    return tuition ? [tuition.id] : [];
  }, [heads]);
  const chosenHeads = heads.filter((h) => (headIds ?? defaultHeads).includes(h.id));
  const sessionName = session ?? nextSession(settings.academic_year);

  /** Where a class moves to: the admin's choice, else the next class in order, the last class passes out. */
  const targetOf = (c: ClassRow): string => {
    const t = target[c.id];
    if (t && (t === PASSED || (classById.has(t) && t !== c.id))) return t;
    const i = classes.findIndex((x) => x.id === c.id);
    return classes[i + 1]?.id ?? PASSED;
  };
  const targetName = (t: string) => (t === PASSED ? "Passed out" : (classById.get(t)?.name ?? ""));

  /** Section in the new class: the one picked, else the same as now if the new class has it, else its first section. */
  const sectionFor = (s: StudentRow, toClass: ClassRow | undefined, pick: string) => {
    const secs = sectionsOf(toClass);
    if (pick && secs.includes(pick)) return pick;
    if (secs.includes(s.section)) return s.section;
    return secs[0] ?? "";
  };

  const actionOf = (s: StudentRow, t: string): Action => (left.has(s.id) ? "left" : failed.has(s.id) ? "keep" : t === PASSED ? "graduate" : "promote");

  const countsOf = (c: ClassRow): Counts => {
    const t = targetOf(c);
    const out: Counts = { promote: 0, keep: 0, graduate: 0, left: 0 };
    for (const s of byClass.get(c.id) ?? []) out[actionOf(s, t)] += 1;
    return out;
  };
  const perClassCounts = classes.map((c) => ({ c, n: countsOf(c), total: byClass.get(c.id)?.length ?? 0 }));
  const totals = perClassCounts.reduce<Counts>(
    (t, { n }) => ({ promote: t.promote + n.promote, keep: t.keep + n.keep, graduate: t.graduate + n.graduate, left: t.left + n.left }),
    { promote: 0, keep: 0, graduate: 0, left: 0 },
  );
  const movingTotal = totals.promote + totals.keep + totals.graduate + totals.left;

  // ------------------------------------------------ fee increase

  const incKey = (classId: string, headId: string) => `${classId}:${headId}`;
  const parse = (v: string | undefined) => (v && v.trim() ? toMinor(v) : 0);
  const increaseOf = (classId: string, headId: string): number => {
    const own = perClass[incKey(classId, headId)];
    return own && own.trim() ? toMinor(own) : parse(every[headId]);
  };
  const badAmount =
    chosenHeads.some((h) => Number.isNaN(parse(every[h.id]))) ||
    classes.some((c) => chosenHeads.some((h) => Number.isNaN(parse(perClass[incKey(c.id, h.id)]))));

  /** "Rs 200 added to Tuition Fee, Rs 100 added to Computer Fee" or "" when nothing is added. */
  const increaseText = (classId: string) =>
    chosenHeads
      .map((h) => ({ h, amount: increaseOf(classId, h.id) }))
      .filter((x) => x.amount > 0)
      .map((x) => `${money(x.amount)} added to ${x.h.name}`)
      .join(", ");

  const toggleHead = (id: string, on: boolean) => {
    const now = headIds ?? defaultHeads;
    setHeadIds(on ? [...now.filter((x) => x !== id), id] : now.filter((x) => x !== id));
  };

  // ------------------------------------------------ run

  const buildMoves = (): PromotionMove[] => {
    const moves: PromotionMove[] = [];
    for (const c of classes) {
      const t = targetOf(c);
      const toClass = classById.get(t);
      const pick = sectionPick[c.id] ?? "";
      for (const s of byClass.get(c.id) ?? []) {
        const action = actionOf(s, t);
        moves.push(action === "promote" ? { studentId: s.id, action, toClassId: t, toSection: sectionFor(s, toClass, pick) } : { studentId: s.id, action });
      }
    }
    return moves;
  };

  const buildIncrements = (): FeeIncrement[] => {
    const out: FeeIncrement[] = [];
    for (const { c, n } of perClassCounts) {
      if (n.promote === 0 && !(raiseKept && n.keep > 0)) continue;
      for (const h of chosenHeads) {
        const amount = increaseOf(c.id, h.id);
        if (amount > 0) out.push({ fromClassId: c.id, feeHeadId: h.id, amount });
      }
    }
    return out;
  };

  const backup = async () => {
    setBackingUp(true);
    try {
      await api.backupNow();
      toast.success("Backup made. You can now move the students.");
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBackingUp(false);
    }
  };

  const run = async () => {
    setErr(null);
    if (!movingTotal) return setErr("There are no studying students to move.");
    if (badAmount) return setErr("Some fee increase amounts are not valid numbers. Please check step 2.");
    const moves = buildMoves();
    const increments = buildIncrements();
    const raisedClasses = new Set(increments.map((i) => i.fromClassId)).size;
    const ok = await confirm({
      title: "Move the students to their next class?",
      message: (
        <>
          <ul className="list-disc space-y-1 pl-5 text-ink-700">
            <li>{count(totals.promote, "student moves", "students move")} up to the next class</li>
            {totals.keep > 0 && <li>{count(totals.keep, "student stays", "students stay")} in the same class (kept back)</li>}
            {totals.graduate > 0 && <li>{count(totals.graduate, "student is", "students are")} marked as passed out</li>}
            {totals.left > 0 && <li>{count(totals.left, "student is", "students are")} marked as left school</li>}
            <li>
              {increments.length
                ? `Fee increase in ${count(raisedClasses, "class", "classes")}, added to each student's own fee${raiseKept ? ", also for students kept back" : ""}`
                : "No fee increase"}
            </li>
            {sessionName.trim() && <li>The session becomes {sessionName.trim()}</li>}
          </ul>
          <p className="mt-3 font-medium text-ink-800">This cannot be undone, except by restoring a backup.</p>
          <p className="mt-1">If you have not made a backup today, choose Cancel and use "Make a backup first".</p>
        </>
      ),
      confirmLabel: "Yes, move them",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api.promoteSession({ moves, increments, increaseKeptBack: raiseKept, newSession: sessionName.trim() });
      setResult(r);
      setFailed(new Set());
      setLeft(new Set());
      setTarget({});
      setSectionPick({});
      toast.success(`${count(r.promoted, "student", "students")} moved to the next class.`);
      bumpData();
      document.getElementById("main-scroll")?.scrollTo({ top: 0 });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // ------------------------------------------------ page

  const header = (
    <PageHeader
      title="Year-end promotion"
      subtitle={`Move every studying student of ${campus.name || "this campus"} to the next class and raise fees for the new session.`}
    />
  );

  if (result) {
    return (
      <>
        {header}
        <Card>
          <div className="flex flex-col items-center py-6 text-center">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 size={24} />
            </span>
            <p className="mt-3 text-[17px] font-semibold text-ink-900">Promotion done</p>
            <p className="mt-1 max-w-lg text-sm text-ink-500">
              Students are now in their new classes. Fee vouchers made from now on use their new fees.
            </p>
          </div>
          <div className="grid grid-cols-5 gap-3">
            <ResultFigure label="Moved up" value={result.promoted} />
            <ResultFigure label="Kept back" value={result.keptBack} />
            <ResultFigure label="Passed out" value={result.graduated} />
            <ResultFigure label="Left school" value={result.left} />
            <ResultFigure label="Fee raised for" value={result.feesIncreased} />
          </div>
          <div className="mt-6 flex justify-center gap-2">
            <Button icon={Users} onClick={() => go("students")}>
              Go to students
            </Button>
            <Button variant="primary" icon={FilePlus2} onClick={() => go("vouchers")}>
              Make fee vouchers
            </Button>
          </div>
        </Card>
      </>
    );
  }

  if (load.error && !load.data) {
    return (
      <>
        {header}
        <Notice tone="error" title="This page could not be loaded" action={<Button size="sm" onClick={() => void load.reload()}>Try again</Button>}>
          {load.error}
        </Notice>
      </>
    );
  }
  if (!load.data) {
    return (
      <>
        {header}
        <LoadingBlock />
      </>
    );
  }
  if (!classes.length) {
    return (
      <>
        {header}
        <Card>
          <EmptyState icon={GraduationCap} title="No classes yet" text="Add the classes in Classes and fees first." action={<Button onClick={() => go("classes", { tab: "classes" })}>Go to classes</Button>} />
        </Card>
      </>
    );
  }

  // Classes shown in step 1, with the students matching the search.
  const shown = classes
    .map((c) => {
      const all = byClass.get(c.id) ?? [];
      const rows = q
        ? all.filter((s) => [s.name, s.fatherName, s.admissionNo, s.rollNo, s.phone].some((v) => v.toLowerCase().includes(q)))
        : all;
      return { c, rows };
    })
    .filter((x) => !q || x.rows.length > 0);

  const summaryColumns: Column<(typeof perClassCounts)[number]>[] = [
    { key: "class", header: "Class", cell: (r) => <span className="font-medium text-ink-900">{r.c.name}</span> },
    { key: "to", header: "Moves to", cell: (r) => targetName(targetOf(r.c)) },
    { key: "students", header: "Students", align: "right", cell: (r) => r.total.toLocaleString("en-US") },
    { key: "up", header: "Move up", align: "right", cell: (r) => r.n.promote.toLocaleString("en-US") },
    { key: "stay", header: "Stay", align: "right", cell: (r) => (r.n.keep ? <span className="text-amber-700">{r.n.keep}</span> : 0) },
    { key: "out", header: "Pass out", align: "right", cell: (r) => r.n.graduate.toLocaleString("en-US") },
    { key: "left", header: "Leave", align: "right", cell: (r) => r.n.left.toLocaleString("en-US") },
    {
      key: "fee",
      header: "Fee increase",
      cell: (r) => {
        const text = increaseText(r.c.id);
        const gets = r.n.promote + (raiseKept ? r.n.keep : 0);
        if (!text || !gets) return <span className="text-ink-400">No increase</span>;
        return (
          <span className="text-ink-700">
            {text}
            <span className="block text-xs text-ink-500">
              For each student{raiseKept ? "" : " moving up"}, on their own fee
            </span>
          </span>
        );
      },
    },
  ];

  return (
    <>
      {header}

      <div className="mb-5">
        <Notice tone="info" title="How it works">
          Everyone moves up to the next class. Tick only the students who failed, they stay in the same class. Students of the last class are
          marked as passed out. The fee increase is added to each student's own fee: with an increase of {money(20000)}, {money(300000)} becomes{" "}
          {money(320000)} and {money(400000)} becomes {money(420000)}.
        </Notice>
      </div>

      <div className="space-y-6">
        {/* ------------------------------------------------ step 1 */}
        <Card
          padded={false}
          title={<StepTitle n={1} title="Who moves where" />}
          subtitle="Open a class to tick the students who failed or left school."
          actions={
            <div className="w-80">
              <SearchBox value={search} onChange={setSearch} placeholder="Find a student by name or admission no." />
            </div>
          }
        >
          {withoutClass > 0 && (
            <div className="px-5 pt-4">
              <Notice tone="warning">
                {count(withoutClass, "studying student has", "studying students have")} no class and will not be moved. Give them a class first.
              </Notice>
            </div>
          )}
          {q && shown.length === 0 ? (
            <EmptyState icon={Search} title="No student found" text="Try a different name or admission no." />
          ) : (
            <div>
              {shown.map(({ c, rows }) => (
                <ClassBlock
                  key={c.id}
                  cls={c}
                  rows={rows}
                  total={byClass.get(c.id)?.length ?? 0}
                  counts={countsOf(c)}
                  open={!!q || opened.has(c.id)}
                  onToggle={() =>
                    setOpened((o) => {
                      const next = new Set(o);
                      if (next.has(c.id)) next.delete(c.id);
                      else next.add(c.id);
                      return next;
                    })
                  }
                  classes={classes}
                  target={targetOf(c)}
                  targetName={targetName(targetOf(c))}
                  onTarget={(t) => setTarget((x) => ({ ...x, [c.id]: t }))}
                  sectionPick={sectionPick[c.id] ?? ""}
                  onSectionPick={(v) => setSectionPick((x) => ({ ...x, [c.id]: v }))}
                  failed={failed}
                  left={left}
                  onFailed={(id, on) =>
                    setFailed((f) => {
                      const next = new Set(f);
                      if (on) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                  onLeft={(id, on) => {
                    setLeft((l) => {
                      const next = new Set(l);
                      if (on) next.add(id);
                      else next.delete(id);
                      return next;
                    });
                    if (on)
                      setFailed((f) => {
                        if (!f.has(id)) return f;
                        const next = new Set(f);
                        next.delete(id);
                        return next;
                      });
                  }}
                />
              ))}
            </div>
          )}
        </Card>

        {/* ------------------------------------------------ step 2 */}
        <Card
          title={<StepTitle n={2} title="Fee increase" />}
          subtitle="Added to each student's own fee when they move up. Fee amounts for new admissions are changed in Classes and fees."
        >
          {heads.length === 0 ? (
            <p className="text-sm text-ink-500">No monthly fees are set up, so there is nothing to raise.</p>
          ) : (
            <div className="space-y-5">
              <div>
                <p className="mb-2 text-[13px] font-medium text-ink-700">Which fees go up?</p>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {heads.map((h) => (
                    <Checkbox key={h.id} checked={chosenHeads.some((x) => x.id === h.id)} onChange={(v) => toggleHead(h.id, v)} label={h.name} />
                  ))}
                </div>
              </div>

              {chosenHeads.length > 0 && (
                <IncreaseTable
                  classes={classes}
                  heads={chosenHeads}
                  every={every}
                  perClass={perClass}
                  incKey={incKey}
                  targetName={(c) => targetName(targetOf(c))}
                  onEvery={(headId, v) => setEvery((x) => ({ ...x, [headId]: v }))}
                  onClass={(k, v) => setPerClass((x) => ({ ...x, [k]: v }))}
                />
              )}

              <div className="grid grid-cols-2 items-start gap-6 border-t border-ink-100 pt-5">
                <Switch
                  checked={raiseKept}
                  onChange={setRaiseKept}
                  label="Also raise the fee of students who stay in the same class"
                  hint={raiseKept ? "Students kept back also get the increase of their class." : "Off: students kept back keep the fee they pay now."}
                />
                <Field
                  label="New session name"
                  hint={`Now ${settings.academic_year?.trim() || "not set"}. Leave empty to keep it as it is.`}
                >
                  <Input value={sessionName} onChange={(e) => setSession(e.target.value)} placeholder="For example 2027-28" />
                </Field>
              </div>
            </div>
          )}
          {heads.length === 0 && (
            <div className="mt-4 max-w-sm">
              <Field label="New session name" hint={`Now ${settings.academic_year?.trim() || "not set"}. Leave empty to keep it as it is.`}>
                <Input value={sessionName} onChange={(e) => setSession(e.target.value)} placeholder="For example 2027-28" />
              </Field>
            </div>
          )}
        </Card>

        {/* ------------------------------------------------ step 3 */}
        <Card title={<StepTitle n={3} title="Check and confirm" />} subtitle="Please check the numbers before moving the students." padded={false}>
          <div className="grid grid-cols-4 gap-4 p-5">
            <StatCard label="Moving up" value={totals.promote.toLocaleString("en-US")} icon={GraduationCap} tone="green" />
            <StatCard label="Staying back" value={totals.keep.toLocaleString("en-US")} tone="amber" hint="Failed, same class" />
            <StatCard label="Passing out" value={totals.graduate.toLocaleString("en-US")} hint="From the last class" />
            <StatCard label="Leaving school" value={totals.left.toLocaleString("en-US")} />
          </div>
          <div className="border-t border-ink-100">
            <DataTable columns={summaryColumns} rows={perClassCounts.filter((r) => r.total > 0)} rowKey={(r) => r.c.id} empty={<EmptyState title="No studying students" />} />
          </div>
          <div className="space-y-4 border-t border-ink-100 p-5">
            <p className="text-sm text-ink-600">
              {raiseKept ? "Students kept back also get the increase." : "Students kept back keep the fee they pay now."} Fee vouchers already made do
              not change.
            </p>
            {err && <Notice tone="error">{err}</Notice>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button icon={DatabaseBackup} loading={backingUp} disabled={busy} onClick={() => void backup()}>
                Make a backup first
              </Button>
              <Button variant="primary" icon={GraduationCap} loading={busy} disabled={!movingTotal || badAmount} onClick={() => void run()}>
                Move students to the next class
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- pieces

function StepTitle({ n, title }: { n: number; title: string }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700">{n}</span>
      {title}
    </span>
  );
}

function ResultFigure({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-ink-50 px-4 py-3 text-center">
      <p className="text-xs text-ink-500">{label}</p>
      <p className="num mt-0.5 text-xl font-semibold text-ink-900">{value.toLocaleString("en-US")}</p>
    </div>
  );
}

/** "30 move up, 2 stay" */
function countsText(n: Counts, toPassed: boolean): string {
  const parts: string[] = [];
  if (toPassed) {
    if (n.graduate) parts.push(`${n.graduate.toLocaleString("en-US")} pass out`);
  } else if (n.promote) parts.push(`${n.promote.toLocaleString("en-US")} move up`);
  if (n.keep) parts.push(`${n.keep.toLocaleString("en-US")} stay`);
  if (n.left) parts.push(`${n.left.toLocaleString("en-US")} ${n.left === 1 ? "leaves" : "leave"}`);
  return parts.join(", ");
}

function ClassBlock({
  cls: c,
  rows,
  total,
  counts,
  open,
  onToggle,
  classes,
  target,
  targetName,
  onTarget,
  sectionPick,
  onSectionPick,
  failed,
  left,
  onFailed,
  onLeft,
}: {
  cls: ClassRow;
  rows: StudentRow[];
  total: number;
  counts: Counts;
  open: boolean;
  onToggle: () => void;
  classes: ClassRow[];
  target: string;
  targetName: string;
  onTarget: (t: string) => void;
  sectionPick: string;
  onSectionPick: (v: string) => void;
  failed: Set<string>;
  left: Set<string>;
  onFailed: (id: string, on: boolean) => void;
  onLeft: (id: string, on: boolean) => void;
}) {
  const toPassed = target === PASSED;
  const toClass = classes.find((x) => x.id === target);
  const targetSections = sectionsOf(toClass);
  const goesTo = (s: StudentRow): ReactNode => {
    if (left.has(s.id)) return <span className="text-ink-500">Leaves school</span>;
    if (failed.has(s.id)) return <span className="font-medium text-amber-700">Stays in {c.name}</span>;
    if (toPassed) return <span className="text-sky-700">Passed out</span>;
    const secs = targetSections;
    const sec = sectionPick && secs.includes(sectionPick) ? sectionPick : secs.includes(s.section) ? s.section : (secs[0] ?? "");
    return <span className="text-ink-800">{[targetName, sec].filter(Boolean).join(" ")}</span>;
  };

  return (
    <div className="border-t border-ink-100 first:border-t-0">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3">
        <button
          type="button"
          aria-label={`${open ? "Hide" : "Show"} students of ${c.name}`}
          aria-expanded={open}
          disabled={!total}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
        >
          <ChevronRight size={16} className={cn("shrink-0 text-ink-400 transition-transform", open && total > 0 && "rotate-90", !total && "opacity-0")} />
          <span className="min-w-0 leading-tight">
            <span className="block text-sm font-semibold text-ink-900">{c.name}</span>
            <span className="mt-0.5 block text-xs text-ink-500">
              {total ? `${count(total, "student", "students")}: ${countsText(counts, toPassed)}` : "No studying students"}
            </span>
          </span>
        </button>
        {total > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-ink-500">Moves to</span>
            <div className="w-44">
              <Select aria-label={`${c.name} moves to`} value={target} onChange={(e) => onTarget(e.target.value)}>
                {classes
                  .filter((x) => x.id !== c.id)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                <option value={PASSED}>Passed out</option>
              </Select>
            </div>
            {!toPassed && targetSections.length > 0 && (
              <div className="w-56">
                <Select aria-label={`${c.name} section in ${targetName}`} value={sectionPick} onChange={(e) => onSectionPick(e.target.value)}>
                  <option value="">Same section where possible</option>
                  {targetSections.map((s) => (
                    <option key={s} value={s}>
                      Everyone to section {s}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        )}
      </div>

      {open && rows.length > 0 && (
        <div className="max-h-[480px] overflow-y-auto border-t border-ink-100 bg-ink-50/40">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead className="sticky top-0 z-10">
              <tr className="text-left text-xs font-medium text-ink-500">
                <th className="border-b border-ink-200 bg-ink-50 py-2 pr-3 pl-12 font-medium">Student</th>
                <th className="border-b border-ink-200 bg-ink-50 px-3 py-2 font-medium">Admission no.</th>
                <th className="border-b border-ink-200 bg-ink-50 px-3 py-2 font-medium">Section now</th>
                <th className="border-b border-ink-200 bg-ink-50 px-3 py-2 font-medium">Goes to</th>
                <th className="border-b border-ink-200 bg-ink-50 px-3 py-2 font-medium">Failed</th>
                <th className="border-b border-ink-200 bg-ink-50 px-3 py-2 pr-5 font-medium">Left school</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const isLeft = left.has(s.id);
                const isFailed = failed.has(s.id);
                return (
                  <tr key={s.id} className={cn(isFailed ? "bg-amber-50/70" : isLeft ? "bg-ink-100/60" : "hover:bg-white")}>
                    <td className="border-b border-ink-100 py-2 pr-3 pl-12">
                      <span className="block leading-tight font-medium text-ink-900">{s.name}</span>
                      {s.fatherName && <span className="block text-xs text-ink-500">{s.fatherName}</span>}
                    </td>
                    <td className="num border-b border-ink-100 px-3 py-2 text-ink-600">{s.admissionNo}</td>
                    <td className="border-b border-ink-100 px-3 py-2 text-ink-600">{s.section || <span className="text-ink-400">None</span>}</td>
                    <td className="border-b border-ink-100 px-3 py-2 whitespace-nowrap">{goesTo(s)}</td>
                    <td className="border-b border-ink-100 px-3 py-2">
                      <label className={cn("inline-flex cursor-pointer items-center gap-2 text-ink-700", isLeft && "cursor-not-allowed opacity-50")}>
                        <input
                          type="checkbox"
                          aria-label={`${s.name} (${s.admissionNo}) failed`}
                          className="h-4 w-4 cursor-pointer accent-brand-600"
                          checked={isFailed}
                          disabled={isLeft}
                          onChange={(e) => onFailed(s.id, e.target.checked)}
                        />
                        <span className="whitespace-nowrap">Failed, stays in {c.name}</span>
                      </label>
                    </td>
                    <td className="border-b border-ink-100 px-3 py-2 pr-5">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-ink-700">
                        <input
                          type="checkbox"
                          aria-label={`${s.name} (${s.admissionNo}) left school`}
                          className="h-4 w-4 cursor-pointer accent-brand-600"
                          checked={isLeft}
                          onChange={(e) => onLeft(s.id, e.target.checked)}
                        />
                        <span className="whitespace-nowrap">Left school</span>
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function IncreaseTable({
  classes,
  heads,
  every,
  perClass,
  incKey,
  targetName,
  onEvery,
  onClass,
}: {
  classes: ClassRow[];
  heads: FeeHead[];
  every: Record<string, string>;
  perClass: Record<string, string>;
  incKey: (classId: string, headId: string) => string;
  targetName: (c: ClassRow) => string;
  onEvery: (headId: string, v: string) => void;
  onClass: (key: string, v: string) => void;
}) {
  const bad = (v: string | undefined) => !!v?.trim() && Number.isNaN(toMinor(v));
  return (
    <div>
      <div className="overflow-hidden rounded-xl border border-ink-200">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-xs font-medium text-ink-500">
              <th className="border-b border-ink-200 bg-ink-50 px-4 py-2.5 text-left font-medium">Class</th>
              <th className="border-b border-ink-200 bg-ink-50 px-3 py-2.5 text-left font-medium">Moves to</th>
              {heads.map((h) => (
                <th key={h.id} className="w-48 border-b border-ink-200 bg-ink-50 px-3 py-2.5 text-right font-medium">
                  Increase in {h.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="bg-brand-50/40">
              <td className="border-b border-ink-200 px-4 py-2.5 font-semibold text-ink-900">Every class</td>
              <td className="border-b border-ink-200 px-3 py-2.5 text-xs text-ink-500">Used for each class left empty below</td>
              {heads.map((h) => (
                <td key={h.id} className="border-b border-ink-200 px-3 py-2">
                  <MoneyInput label={`Increase in ${h.name} for every class`} value={every[h.id] ?? ""} onChange={(v) => onEvery(h.id, v)} />
                  {bad(every[h.id]) && <p className="mt-1 text-right text-xs text-brand-700">Not a valid amount</p>}
                </td>
              ))}
            </tr>
            {classes.map((c) => (
              <tr key={c.id} className="hover:bg-ink-50/60">
                <td className="border-b border-ink-100 px-4 py-2 font-medium text-ink-800">{c.name}</td>
                <td className="border-b border-ink-100 px-3 py-2 text-ink-600">{targetName(c)}</td>
                {heads.map((h) => {
                  const k = incKey(c.id, h.id);
                  return (
                    <td key={h.id} className="border-b border-ink-100 px-3 py-1.5">
                      <MoneyInput
                        label={`Increase in ${h.name} for ${c.name}`}
                        value={perClass[k] ?? ""}
                        placeholder={every[h.id]?.trim() || "0"}
                        onChange={(v) => onClass(k, v)}
                      />
                      {bad(perClass[k]) && <p className="mt-1 text-right text-xs text-brand-700">Not a valid amount</p>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-ink-500">
        Leave a class empty to use the amount for every class. Type 0 for no increase in that class. Students who pass out get no increase.
      </p>
    </div>
  );
}
