// Students of the current campus: the list with filters, adding and editing students,
// importing from Excel, and moving several students at once.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  ArrowRightLeft,
  Download,
  FileDown,
  FileUp,
  GraduationCap,
  HandCoins,
  Printer,
  Search,
  UserPlus,
  Users,
  UserX,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import {
  api,
  errorText,
  type ClassFee,
  type ClassRow,
  type Concession,
  type FeeHead,
  type ImportResult,
  type Student,
  type StudentFee,
  type StudentRow,
  type StudentStatus,
} from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { major, minorToInput, money, periodLong, STATUS_LABELS, toMinor, today } from "../lib/format";
import { useReportTools } from "../lib/tools";
import { describeFeeHead } from "./Classes";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  DataTable,
  EmptyState,
  Field,
  Input,
  LoadingBlock,
  Modal,
  MoneyInput,
  Notice,
  PageHeader,
  SearchBox,
  Select,
  StatCard,
  Textarea,
  Toolbar,
  useDialogs,
  useToast,
  type Column,
} from "../components/ui";

// ---------------------------------------------------------------- small shared pieces

const STATUS_FILTERS: { value: "" | StudentStatus; label: string }[] = [
  { value: "active", label: "Studying" },
  { value: "left", label: "Left school" },
  { value: "graduated", label: "Passed out" },
  { value: "", label: "All" },
];

/** Sections of a class, from its comma separated list. */
export function sectionsOf(c?: ClassRow): string[] {
  return (c?.sections ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "Class 5 A" */
export function classLabel(className: string, section: string): string {
  return [className, section].filter(Boolean).join(" ");
}

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "active" ? "green" : status === "graduated" ? "blue" : "gray";
  return <Badge tone={tone}>{STATUS_LABELS[status] ?? status}</Badge>;
}

/** Still due in red, paid in advance in green, or "Nothing due". */
export function BalanceText({ balance }: { balance: number }) {
  if (balance > 0) return <span className="font-medium text-brand-700">{money(balance)}</span>;
  if (balance < 0)
    return (
      <span className="inline-block text-right leading-tight">
        <span className="font-medium text-emerald-700">{money(-balance)}</span>
        <span className="block text-[11px] text-emerald-600">Paid in advance</span>
      </span>
    );
  return <span className="text-ink-400">Nothing due</span>;
}

/** A large selectable option (used for choices like "move" or "mark as left"). */
export function ChoiceCard({
  active,
  icon: Icon,
  title,
  text,
  onClick,
}: {
  active: boolean;
  icon: LucideIcon;
  title: string;
  text?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
        active ? "border-brand-300 bg-brand-50/50 ring-1 ring-brand-200" : "border-ink-200 hover:border-ink-300 hover:bg-ink-50",
      )}
    >
      <span
        className={cn(
          "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
          active ? "bg-brand-100 text-brand-700" : "bg-ink-100 text-ink-500",
        )}
      >
        <Icon size={18} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink-900">{title}</span>
        {text && <span className="mt-0.5 block text-xs leading-relaxed text-ink-500">{text}</span>}
      </span>
    </button>
  );
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- students list

export function StudentsPage() {
  const { can, go, campus } = useApp();
  const { exportExcel, printReport } = useReportTools();
  const canEdit = can("accountant");

  const [search, setSearch] = useState("");
  const q = useDebounced(search.trim());
  const [classId, setClassId] = useState("");
  const [section, setSection] = useState("");
  const [status, setStatus] = useState<"" | StudentStatus>("active");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const classes = useLoad(() => api.listClasses(), []);
  const list = useLoad(() => api.listStudents({ search: q, classId, section, status }), [q, classId, section, status]);

  const classList = classes.data ?? [];
  const chosenClass = classList.find((c) => c.id === classId);
  const sectionOptions = sectionsOf(chosenClass);
  const rows = list.data ?? [];
  const picked = rows.filter((r) => selected.has(r.id));
  const totalDue = rows.reduce((sum, r) => sum + Math.max(0, r.balance), 0);
  const totalAdvance = rows.reduce((sum, r) => sum + Math.max(0, -r.balance), 0);
  const owing = rows.filter((r) => r.balance > 0).length;
  const filtered = !!(q || classId || section || status !== "active");

  const clearFilters = () => {
    setSearch("");
    setClassId("");
    setSection("");
    setStatus("active");
  };

  const filterText = [
    chosenClass?.name ?? "All classes",
    section && `section ${section}`,
    status ? STATUS_LABELS[status]!.toLowerCase() : "all students",
    q && `matching "${q}"`,
  ]
    .filter(Boolean)
    .join(", ");

  const balanceForPrint = (b: number) => (b > 0 ? money(b) : b < 0 ? `${money(-b)} in advance` : "Nothing due");

  const doExport = () =>
    void exportExcel({
      fileName: "Students",
      title: "Students",
      subtitle: `${campus.name}: ${filterText}`,
      columns: [
        "Admission no.",
        "Roll no.",
        "Student name",
        "Father / guardian",
        "Class",
        "Section",
        "Phone",
        "Status",
        "Total charged",
        "Total paid",
        "Still due (minus means paid in advance)",
      ],
      rows: rows.map((r) => [
        r.admissionNo,
        r.rollNo,
        r.name,
        r.fatherName,
        r.className,
        r.section,
        r.phone,
        STATUS_LABELS[r.status] ?? r.status,
        major(r.billed),
        major(r.paid),
        major(r.balance),
      ]),
    });

  const doPrint = () =>
    printReport({
      title: "Students",
      subtitle: filterText,
      landscape: true,
      columns: [
        { header: "Admission no." },
        { header: "Student" },
        { header: "Father / guardian" },
        { header: "Class" },
        { header: "Phone" },
        { header: "Status" },
        { header: "Still due", align: "right" },
      ],
      rows: rows.map((r) => [
        r.admissionNo,
        r.name,
        r.fatherName,
        classLabel(r.className, r.section),
        r.phone,
        STATUS_LABELS[r.status] ?? r.status,
        balanceForPrint(r.balance),
      ]),
      totals: ["", plural(rows.length, "student", "students"), "", "", "", "Total still due", money(totalDue)],
      summary: [
        ["Students", rows.length.toLocaleString("en-US")],
        ["Still due", money(totalDue)],
        ["Paid in advance", money(totalAdvance)],
      ],
    });

  const columns: Column<StudentRow>[] = [
    {
      key: "adm",
      header: "Admission no.",
      width: "120px",
      cell: (r) => <span className="num text-ink-600">{r.admissionNo}</span>,
    },
    {
      key: "name",
      header: "Name",
      sortValue: (r) => r.name.toLowerCase(),
      cell: (r) => (
        <div className="min-w-0 leading-tight">
          <span className="font-medium text-ink-900">{r.name}</span>
          {r.fatherName && <span className="mt-0.5 block text-xs text-ink-500">{r.fatherName}</span>}
        </div>
      ),
    },
    {
      key: "class",
      header: "Class and section",
      cell: (r) => (
        <span className="whitespace-nowrap">
          {r.className || <span className="text-ink-400">No class</span>}
          {r.section && <span className="ml-1.5 text-ink-500">Section {r.section}</span>}
        </span>
      ),
    },
    { key: "phone", header: "Phone", cell: (r) => <span className="num whitespace-nowrap">{r.phone}</span> },
    { key: "status", header: "Status", cell: (r) => <StatusBadge status={r.status} /> },
    {
      key: "balance",
      header: "Still due",
      align: "right",
      sortValue: (r) => r.balance,
      cell: (r) => <BalanceText balance={r.balance} />,
    },
  ];

  const emptyState = filtered ? (
    <EmptyState
      icon={Search}
      title="No students match"
      text="Try a different name or change the filters above."
      action={<Button onClick={clearFilters}>Clear filters</Button>}
    />
  ) : (
    <EmptyState
      icon={Users}
      title="No students yet"
      text={canEdit ? "Add your first student, or bring in your whole list from an Excel file." : "Students will show here once the office adds them."}
      action={
        canEdit ? (
          <div className="flex gap-2">
            <Button variant="primary" icon={UserPlus} onClick={() => setAdding(true)}>
              Add the first student
            </Button>
            <Button icon={FileUp} onClick={() => setImporting(true)}>
              Bring in a list from Excel
            </Button>
          </div>
        ) : undefined
      }
    />
  );

  return (
    <>
      <PageHeader
        title="Students"
        subtitle={`Everyone admitted at ${campus.name || "this campus"}. Click a student to open their fee account.`}
        actions={
          <>
            <Button icon={FileDown} onClick={doExport} disabled={!rows.length}>
              Export to Excel
            </Button>
            <Button icon={Printer} onClick={doPrint} disabled={!rows.length}>
              Print list
            </Button>
            {canEdit && (
              <Button icon={FileUp} onClick={() => setImporting(true)}>
                Import from Excel
              </Button>
            )}
            {canEdit && (
              <Button
                icon={ArrowRightLeft}
                disabled={!picked.length}
                title={picked.length ? undefined : "Tick students in the list first"}
                onClick={() => setPromoting(true)}
              >
                Move selected{picked.length ? ` (${picked.length})` : ""}
              </Button>
            )}
            {can("admin") && (
              <Button icon={GraduationCap} onClick={() => go("promotion")}>
                Year-end promotion
              </Button>
            )}
            {canEdit && (
              <Button variant="primary" icon={UserPlus} onClick={() => setAdding(true)}>
                Add student
              </Button>
            )}
          </>
        }
      />

      <div className="mb-5 grid grid-cols-3 gap-4">
        <StatCard label="Students shown" value={rows.length.toLocaleString("en-US")} icon={Users} hint={filterText} />
        <StatCard
          label="Still due"
          value={money(totalDue)}
          icon={HandCoins}
          tone="brand"
          hint={owing ? `From ${plural(owing, "student", "students")} in this list` : "Nobody in this list owes fees"}
        />
        <StatCard label="Paid in advance" value={money(totalAdvance)} icon={Wallet} tone="green" hint="Extra paid, used on later fee vouchers" />
      </div>

      <Toolbar>
        <Field label="Search" className="w-80">
          <SearchBox value={search} onChange={setSearch} placeholder="Name, father, admission no. or phone" />
        </Field>
        <Field label="Class" className="w-48">
          <Select
            value={classId}
            onChange={(e) => {
              setClassId(e.target.value);
              setSection("");
            }}
          >
            <option value="">All classes</option>
            {classList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Section" className="w-36">
          <Select value={section} onChange={(e) => setSection(e.target.value)} disabled={!sectionOptions.length}>
            <option value="">All sections</option>
            {sectionOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status" className="w-40">
          <Select value={status} onChange={(e) => setStatus(e.target.value as "" | StudentStatus)}>
            {STATUS_FILTERS.map((f) => (
              <option key={f.label} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </Field>
        {filtered && (
          <Button variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        )}
      </Toolbar>

      {list.error && (
        <div className="mb-4">
          <Notice tone="error" title="The student list could not be loaded" action={<Button size="sm" onClick={() => void list.reload()}>Try again</Button>}>
            {list.error}
          </Notice>
        </div>
      )}

      <Card padded={false} className="overflow-hidden">
        {canEdit && picked.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-b border-ink-100 bg-brand-50/50 px-4 py-2.5 text-sm">
            <span className="text-ink-700">
              <span className="font-semibold">{picked.length}</span> {picked.length === 1 ? "student" : "students"} ticked
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
              <Button size="sm" variant="subtle" icon={ArrowRightLeft} aria-label="Move selected students" onClick={() => setPromoting(true)}>
                Move selected
              </Button>
            </div>
          </div>
        )}
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          loading={list.loading && !list.data}
          onRowClick={(r) => go("student", { id: r.id })}
          selected={canEdit ? selected : undefined}
          onSelectedChange={canEdit ? setSelected : undefined}
          empty={emptyState}
        />
      </Card>

      <StudentFormModal open={adding} onClose={() => setAdding(false)} />
      <ImportModal open={importing} onClose={() => setImporting(false)} />
      <PromoteModal
        open={promoting}
        students={picked}
        classes={classList}
        onClose={() => setPromoting(false)}
        onDone={() => {
          setSelected(new Set());
          setPromoting(false);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------- import from Excel

function ImportStep({ n, title, text, action, done }: { n: number; title: string; text: ReactNode; action: ReactNode; done?: boolean }) {
  return (
    <div className="flex items-start gap-4 rounded-xl border border-ink-200 p-4">
      <span
        className={cn(
          "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
          done ? "bg-emerald-50 text-emerald-700" : "bg-brand-50 text-brand-700",
        )}
      >
        {n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink-900">{title}</p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-500">{text}</p>
        <div className="mt-3">{action}</div>
      </div>
    </div>
  );
}

function ResultFigure({ label, value, tone }: { label: string; value: number; tone: "green" | "amber" | "gray" }) {
  const color = { green: "text-emerald-700", amber: "text-amber-700", gray: "text-ink-900" }[tone];
  return (
    <div className="rounded-lg bg-ink-50 px-4 py-3">
      <p className="text-xs text-ink-500">{label}</p>
      <p className={cn("num mt-0.5 text-xl font-semibold", color)}>{value.toLocaleString("en-US")}</p>
    </div>
  );
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { bumpData } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();
  const [busy, setBusy] = useState<"" | "template" | "import">("");
  const [templateSaved, setTemplateSaved] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (open) {
      setBusy("");
      setTemplateSaved(false);
      setResult(null);
      setFileName("");
      setErr(null);
    }
  }, [open]);

  const downloadTemplate = async () => {
    setErr(null);
    try {
      const path = await saveDialog({
        defaultPath: "Students template.xlsx",
        filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
      });
      if (!path) return;
      setBusy("template");
      await api.studentsTemplate(path);
      setTemplateSaved(true);
      toast.success("Template saved. Fill it in, then come back for step 2.", { label: "Show file", run: () => void revealItemInDir(path) });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy("");
    }
  };

  const chooseFile = async () => {
    setErr(null);
    try {
      const path = await openDialog({
        multiple: false,
        directory: false,
        filters: [{ name: "Excel or CSV file", extensions: ["xlsx", "xls", "csv"] }],
      });
      if (!path) return;
      const name = path.split(/[\\/]/).pop() ?? path;
      const ok = await confirm({
        title: "Add the students in this file?",
        message: (
          <>
            <p>
              Students from <span className="font-medium text-ink-800">{name}</span> will be added to this campus.
            </p>
            <p className="mt-2">Rows with an admission no. that is already used will be skipped. Classes that do not exist yet will be created.</p>
          </>
        ),
        confirmLabel: "Add students",
      });
      if (!ok) return;
      setBusy("import");
      setFileName(name);
      setResult(null);
      const r = await api.importStudents(path);
      setResult(r);
      if (r.imported > 0 || r.createdClasses.length > 0) bumpData();
      if (r.imported > 0) toast.success(`${plural(r.imported, "student", "students")} added.`);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy("");
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissable={!busy}
      size="lg"
      title="Import students from Excel"
      subtitle="Add many students at once from a filled-in Excel file."
      footer={
        <Button variant={result ? "primary" : "ghost"} onClick={onClose} disabled={!!busy}>
          {result ? "Done" : "Close"}
        </Button>
      }
    >
      <div className="space-y-3">
        <ImportStep
          n={1}
          done={templateSaved}
          title="Download the template"
          text="An Excel file with the right columns. The first row is an example, please delete it before adding your students."
          action={
            <Button icon={Download} loading={busy === "template"} disabled={busy === "import"} onClick={() => void downloadTemplate()}>
              Download the template
            </Button>
          }
        />
        <ImportStep
          n={2}
          done={!!result}
          title="Choose your filled file"
          text="Excel or CSV file. Student name and class are needed on every row, everything else is optional."
          action={
            <Button variant="primary" icon={FileUp} loading={busy === "import"} disabled={busy === "template"} onClick={() => void chooseFile()}>
              Choose your filled file
            </Button>
          }
        />

        {err && <Notice tone="error">{err}</Notice>}

        {result && (
          <div className="animate-in rounded-xl border border-ink-200 p-4">
            <p className="text-sm font-medium text-ink-900">Results for {fileName}</p>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <ResultFigure label="Students added" value={result.imported} tone="green" />
              <ResultFigure label="Rows skipped" value={result.skipped} tone={result.skipped ? "amber" : "gray"} />
              <ResultFigure label="New classes created" value={result.createdClasses.length} tone="gray" />
            </div>
            {result.createdClasses.length > 0 && (
              <div className="mt-3">
                <Notice tone="info" title={`New classes: ${result.createdClasses.join(", ")}`}>
                  Please set the fees for these classes in Classes and fees before making fee vouchers.
                </Notice>
              </div>
            )}
            {result.errors.length > 0 && (
              <div className="mt-4">
                <p className="text-[13px] font-medium text-ink-700">Rows that need your attention</p>
                <ul className="selectable mt-1.5 max-h-56 space-y-1.5 overflow-y-auto rounded-lg bg-amber-50/60 p-3 text-sm text-ink-700">
                  {result.errors.map((e, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                      <span>{e}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-ink-500">Fix these rows in your file and import it again. Students already added will be skipped.</p>
              </div>
            )}
            {result.imported === 0 && result.errors.length === 0 && (
              <p className="mt-3 text-sm text-ink-500">No students were found in this file.</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- move selected students (no fee change)

type PromoteMode = "move" | "graduated" | "left";

function PromoteModal({
  open,
  students,
  classes,
  onClose,
  onDone,
}: {
  open: boolean;
  students: StudentRow[];
  classes: ClassRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const { bumpData } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();
  const [mode, setMode] = useState<PromoteMode>("move");
  const [classId, setClassId] = useState("");
  const [section, setSection] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (open) {
      setMode("move");
      setClassId("");
      setSection("");
      setBusy(false);
      setErr(null);
    }
  }, [open]);

  const target = classes.find((c) => c.id === classId);
  const targetSections = sectionsOf(target);
  const count = students.length;
  const who = count === 1 ? students[0]!.name : plural(count, "student", "students");

  // "Class 4 (10), Class 5 (2)"
  const fromCounts = new Map<string, number>();
  for (const s of students) {
    const k = classLabel(s.className, s.section) || "No class";
    fromCounts.set(k, (fromCounts.get(k) ?? 0) + 1);
  }
  const fromText = [...fromCounts].map(([k, n]) => `${k} (${n})`).join(", ");

  const submit = async () => {
    setErr(null);
    if (!count) return setErr("Please tick at least one student in the list.");
    if (mode === "move" && !classId) return setErr("Please choose the class to move them to.");
    const dest = target ? classLabel(target.name, section) : "";
    const title =
      mode === "move" ? `Move ${who} to ${dest}?` : mode === "graduated" ? `Mark ${who} as passed out?` : `Mark ${who} as left school?`;
    const message =
      mode === "move" ? (
        <>
          <p>They will be marked as studying in {dest}. Each student keeps their own monthly fee, it does not change with the move.</p>
          <p className="mt-2">Fee vouchers already made stay as they are. To move everyone up and raise fees at the end of the year, use Year-end promotion.</p>
        </>
      ) : (
        <>
          <p>They will no longer get monthly fee vouchers.</p>
          <p className="mt-2">Their fee account stays as it is, and anything still due can still be collected.</p>
        </>
      );
    const ok = await confirm({
      title,
      message,
      confirmLabel: mode === "move" ? "Yes, move them" : "Yes, update them",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const n = await api.promoteStudents(
        students.map((s) => s.id),
        mode === "move" ? classId : "",
        mode === "move" ? section : "",
        mode === "move" ? "active" : mode,
      );
      const done = plural(n, "student", "students");
      toast.success(
        mode === "move" ? `${done} moved to ${dest}.` : mode === "graduated" ? `${done} marked as passed out.` : `${done} marked as left school.`,
      );
      bumpData();
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissable={!busy}
      title="Move selected students"
      subtitle={count ? `${plural(count, "student", "students")} ticked: ${fromText}` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()} disabled={!count}>
            Continue
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-2.5">
          <ChoiceCard
            active={mode === "move"}
            icon={ArrowRightLeft}
            title="Move to another class"
            text="For a change of class or section. Their own monthly fees stay the same."
            onClick={() => setMode("move")}
          />
          <ChoiceCard
            active={mode === "graduated"}
            icon={GraduationCap}
            title="Mark as passed out"
            text="They finished school here. No more monthly fee vouchers."
            onClick={() => setMode("graduated")}
          />
          <ChoiceCard
            active={mode === "left"}
            icon={UserX}
            title="Mark as left school"
            text="They stopped coming. No more monthly fee vouchers."
            onClick={() => setMode("left")}
          />
        </div>

        {mode === "move" && (
          <div className="grid grid-cols-2 gap-4 rounded-xl bg-ink-50 p-4">
            <Field label="New class" required>
              <Select
                value={classId}
                onChange={(e) => {
                  setClassId(e.target.value);
                  setSection("");
                }}
              >
                <option value="">Choose a class</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Section" hint={classId && !targetSections.length ? "This class has no sections." : undefined}>
              <Select value={section} onChange={(e) => setSection(e.target.value)} disabled={!targetSections.length}>
                <option value="">No section</option>
                {targetSections.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}

        {count > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-medium text-ink-500">Students</p>
            <p className="text-sm leading-relaxed text-ink-700">
              {students
                .slice(0, 8)
                .map((s) => s.name)
                .join(", ")}
              {count > 8 && <span className="text-ink-500"> and {plural(count - 8, "other", "others")}</span>}
            </p>
          </div>
        )}

        {err && <Notice tone="error">{err}</Notice>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- add or edit a student

interface FormState {
  name: string;
  admissionNo: string;
  rollNo: string;
  gender: string;
  dob: string;
  admissionDate: string;
  /** First month fees are charged, YYYY-MM. */
  feeStart: string;
  classId: string;
  section: string;
  fatherName: string;
  motherName: string;
  phone: string;
  phone2: string;
  email: string;
  address: string;
  familyCode: string;
  status: StudentStatus;
  notes: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  admissionNo: "",
  rollNo: "",
  gender: "",
  dob: "",
  admissionDate: "",
  feeStart: "",
  classId: "",
  section: "",
  fatherName: "",
  motherName: "",
  phone: "",
  phone2: "",
  email: "",
  address: "",
  familyCode: "",
  status: "active",
  notes: "",
};

function formFromStudent(s: Student): FormState {
  return {
    name: s.name,
    admissionNo: s.admissionNo,
    rollNo: s.rollNo,
    gender: s.gender,
    dob: s.dob,
    admissionDate: s.admissionDate,
    feeStart: s.feeStart || s.admissionDate.slice(0, 7),
    classId: s.classId,
    section: s.section,
    fatherName: s.fatherName,
    motherName: s.motherName,
    phone: s.phone,
    phone2: s.phone2,
    email: s.email,
    address: s.address,
    familyCode: s.familyCode,
    status: s.status,
    notes: s.notes,
  };
}

interface ConcDraft {
  kind: "percent" | "fixed";
  value: string;
  reason: string;
}

const snapshot = (f: FormState, c: Record<string, ConcDraft>, once: string[], own: Record<string, string>) =>
  JSON.stringify([f, c, [...once].sort(), own]);

/** "20% off" or "Rs. 500 off" */
export function concessionText(kind: string, value: number): string {
  return kind === "percent" ? `${value}% off` : `${money(value)} off`;
}

/** "Only in August" for fees charged in some months, empty for every month. */
export function feeMonthsHint(h: FeeHead): string {
  return h.frequency === "monthly" && h.months ? describeFeeHead(h) : "";
}

/** "every month" or "in the months it is charged". */
const feeWhen = (h: FeeHead) => (h.months ? "in the months it is charged" : "every month");

function FormSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-ink-100 pt-5 first:border-t-0 first:pt-0">
      <h4 className="text-sm font-semibold text-ink-900">{title}</h4>
      {hint && <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{hint}</p>}
      <div className="mt-3.5">{children}</div>
    </section>
  );
}

export function StudentFormModal({
  open,
  studentId,
  onClose,
  onSaved,
}: {
  open: boolean;
  studentId?: string;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const { bumpData, go } = useApp();
  const toast = useToast();
  const { confirm } = useDialogs();
  const isNew = !studentId;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [heads, setHeads] = useState<FeeHead[]>([]);
  const [fees, setFees] = useState<ClassFee[]>([]);
  /** Concessions on fees not shown in the form (inactive heads); kept as they are. */
  const [kept, setKept] = useState<Concession[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [conc, setConc] = useState<Record<string, ConcDraft>>({});
  const [startConc, setStartConc] = useState<Record<string, ConcDraft>>({});
  const [once, setOnce] = useState<string[]>([]);
  /** This student's own monthly fees as typed, by fee type. */
  const [own, setOwn] = useState<Record<string, string>>({});
  /** The amounts when the form opened (existing students), to list what changed. */
  const [startOwn, setStartOwn] = useState<Record<string, string>>({});
  /** Fee types that already had the student's own amount saved. */
  const [hadOwn, setHadOwn] = useState<Set<string>>(() => new Set());
  /** Fee amounts the user typed (new students: not refilled when the class changes). */
  const [touchedFees, setTouchedFees] = useState<Set<string>>(() => new Set());
  /** The user picked the fee start month (new students: it no longer follows the admission date). */
  const [feeStartTouched, setFeeStartTouched] = useState(false);
  const [startFeeStart, setStartFeeStart] = useState("");
  const [initial, setInitial] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asking = useRef(false);

  useLayoutEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setLoadError(null);
    setErrors({});
    setSaveError(null);
    setBusy(false);
    void (async () => {
      try {
        const [cls, hs, fs, detail, nextNo] = await Promise.all([
          api.listClasses(),
          api.listFeeHeads(),
          api.getFeeStructure(),
          studentId ? api.getStudent(studentId) : Promise.resolve(null),
          studentId ? Promise.resolve("") : api.nextAdmissionNo(),
        ]);
        if (!live) return;
        const monthly = hs.filter((h) => h.active && h.frequency === "monthly");
        const existing = detail?.concessions ?? [];
        const day = today();
        const f: FormState = detail
          ? formFromStudent(detail.student)
          : { ...EMPTY_FORM, admissionNo: nextNo, admissionDate: day, feeStart: day.slice(0, 7) };
        const c: Record<string, ConcDraft> = {};
        const o: Record<string, string> = {};
        for (const h of monthly) {
          const e = existing.find((x) => x.feeHeadId === h.id);
          c[h.id] = e
            ? { kind: e.kind, value: e.kind === "percent" ? String(e.value) : minorToInput(e.value), reason: e.reason }
            : { kind: "percent", value: "", reason: "" };
          // Existing student: their own amount, or what the class charges when none is saved yet.
          const mine = detail?.fees.find((x) => x.feeHeadId === h.id);
          const amount = mine?.amount ?? detail?.classFees.find((x) => x.feeHeadId === h.id)?.amount ?? 0;
          o[h.id] = mine || amount > 0 ? minorToInput(amount) : "";
        }
        setClasses(cls);
        setHeads(hs);
        setFees(fs);
        setKept(existing.filter((x) => !monthly.some((h) => h.id === x.feeHeadId)));
        setForm(f);
        setConc(c);
        setStartConc(c);
        setOnce([]);
        setOwn(o);
        setStartOwn(o);
        setHadOwn(new Set((detail?.fees ?? []).map((x) => x.feeHeadId)));
        setTouchedFees(new Set());
        setFeeStartTouched(false);
        setStartFeeStart(f.feeStart);
        setInitial(snapshot(f, c, [], o));
      } catch (e) {
        if (live) setLoadError(errorText(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [open, studentId]);

  const monthlyHeads = heads.filter((h) => h.active && h.frequency === "monthly").sort((a, b) => a.sortOrder - b.sortOrder);
  const onceHeads = heads.filter((h) => h.active && h.frequency === "once").sort((a, b) => a.sortOrder - b.sortOrder);
  const chosenClass = classes.find((c) => c.id === form.classId);
  const sectionOptions = sectionsOf(chosenClass);
  if (form.section && !sectionOptions.includes(form.section)) sectionOptions.push(form.section);
  const classFeeOf = (classId: string, headId: string) => fees.find((x) => x.classId === classId && x.feeHeadId === headId)?.amount ?? 0;
  const feeFor = (headId: string) => classFeeOf(form.classId, headId);
  /** This student's own monthly amount as typed (0 when empty or not a number). */
  const ownAmount = (headId: string) => {
    const m = toMinor(own[headId] ?? "");
    return Number.isNaN(m) ? 0 : m;
  };
  const usualMonthly = monthlyHeads.filter((h) => !h.months).reduce((t, h) => t + ownAmount(h.id), 0);

  const dirty = !loading && !loadError && snapshot(form, conc, once, own) !== initial;

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors(({ [k]: _drop, ...rest }) => rest);
  };
  const setOwnFee = (headId: string, v: string) => {
    setOwn((o) => ({ ...o, [headId]: v }));
    setTouchedFees((t) => (t.has(headId) ? t : new Set(t).add(headId)));
    const key = `f:${headId}`;
    if (errors[key]) setErrors(({ [key]: _drop, ...rest }) => rest);
  };
  const changeClass = (classId: string) => {
    const next = classes.find((c) => c.id === classId);
    setForm((f) => ({ ...f, classId, section: sectionsOf(next).includes(f.section) ? f.section : "" }));
    if (errors.classId) setErrors(({ classId: _drop, ...rest }) => rest);
    // A new student gets the chosen class's fees, except amounts the user typed.
    if (isNew) {
      setOwn((o) => {
        const out = { ...o };
        for (const h of monthlyHeads) {
          if (touchedFees.has(h.id)) continue;
          const amount = classFeeOf(classId, h.id);
          out[h.id] = amount > 0 ? minorToInput(amount) : "";
        }
        return out;
      });
    }
  };
  const changeAdmissionDate = (v: string) => {
    setForm((f) => ({ ...f, admissionDate: v, feeStart: isNew && !feeStartTouched && v ? v.slice(0, 7) : f.feeStart }));
  };
  const setDraft = (headId: string, patch: Partial<ConcDraft>) => {
    setConc((c) => ({ ...c, [headId]: { ...(c[headId] ?? { kind: "percent", value: "", reason: "" }), ...patch } }));
    const key = `c:${headId}`;
    if (errors[key]) setErrors(({ [key]: _drop, ...rest }) => rest);
  };

  const requestClose = async () => {
    if (busy || asking.current) return;
    if (dirty) {
      asking.current = true;
      const ok = await confirm({
        title: "Discard your changes?",
        message: "The changes you made in this form have not been saved yet.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        tone: "danger",
      });
      asking.current = false;
      if (!ok) return;
    }
    onClose();
  };

  const parseDraft = (d: ConcDraft | undefined): { value: number; error?: string } => {
    const raw = d?.value.trim() ?? "";
    if (!d || !raw) return { value: 0 };
    if (d.kind === "percent") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 100) return { value: 0, error: "Enter a whole number from 0 to 100." };
      return { value: n };
    }
    const m = toMinor(raw);
    if (Number.isNaN(m) || m < 0) return { value: 0, error: "Please enter a valid amount." };
    return { value: m };
  };

  const save = async () => {
    setSaveError(null);
    const errs: Record<string, string> = {};
    if (!form.name.trim()) errs.name = "Please enter the student's name.";
    if (!form.classId) errs.classId = "Please choose a class.";
    if (form.email.trim() && !/^\S+@\S+\.\S+$/.test(form.email.trim())) errs.email = "This email address does not look right.";

    const concessions: Concession[] = [...kept];
    const changes: string[] = [];

    // Fee start month.
    const admissionMonth = form.admissionDate.slice(0, 7);
    if (isNew) {
      if (form.feeStart && form.feeStart !== admissionMonth) {
        changes.push(`Fees start from ${periodLong(form.feeStart)}. No fee vouchers are made before this month.`);
      }
    } else if (form.feeStart !== startFeeStart) {
      changes.push(
        form.feeStart
          ? `Fees start from ${periodLong(form.feeStart)}${startFeeStart ? ` instead of ${periodLong(startFeeStart)}` : ""}. No fee vouchers are made before this month.`
          : "Fees start from the admission month.",
      );
    }

    // This student's own monthly fees.
    const ownFees: StudentFee[] = [];
    for (const h of monthlyHeads) {
      const amount = toMinor(own[h.id] ?? "");
      if (Number.isNaN(amount) || amount < 0) {
        errs[`f:${h.id}`] = "Please enter a valid amount.";
        continue;
      }
      const classFee = feeFor(h.id);
      // Send every amount the form shows; skip fee types this student and the class do not have at all.
      if (amount > 0 || classFee > 0 || hadOwn.has(h.id)) ownFees.push({ feeHeadId: h.id, amount });
      if (isNew) {
        if (form.classId && amount !== classFee) {
          changes.push(
            amount > 0
              ? `${h.name}: ${money(amount)} ${feeWhen(h)} (new admissions to this class pay ${money(classFee)})`
              : `${h.name}: not charged to this student (new admissions to this class pay ${money(classFee)})`,
          );
        }
      } else {
        const before = toMinor(startOwn[h.id] ?? "") || 0;
        if (amount !== before) changes.push(`${h.name}: ${money(before)} changed to ${money(amount)} ${feeWhen(h)}`);
      }
    }

    for (const h of monthlyHeads) {
      const d = conc[h.id];
      const { value, error } = parseDraft(d);
      if (error) {
        errs[`c:${h.id}`] = error;
        continue;
      }
      const fee = ownAmount(h.id);
      if (d?.kind === "fixed" && fee > 0 && value > fee) {
        errs[`c:${h.id}`] = `This is more than this student's fee of ${money(fee)}.`;
        continue;
      }
      if (value > 0 && d) concessions.push({ feeHeadId: h.id, kind: d.kind, value, reason: d.reason.trim() });
      const before = parseDraft(startConc[h.id]).value;
      const beforeKind = startConc[h.id]?.kind;
      if (value !== before || (value > 0 && d?.kind !== beforeKind)) {
        changes.push(value > 0 && d ? `${h.name}: ${concessionText(d.kind, value)} on every monthly fee voucher` : `${h.name}: concession removed`);
      }
    }
    const chargeOnceHeads = isNew ? once.filter((id) => feeFor(id) > 0) : [];
    for (const id of chargeOnceHeads) {
      const h = heads.find((x) => x.id === id);
      if (h) changes.push(`${h.name}: ${money(feeFor(id))} added to the next fee voucher`);
    }

    if (Object.keys(errs).length) {
      setErrors(errs);
      setSaveError("Please check the fields marked in red.");
      return;
    }

    if (changes.length) {
      const ok = await confirm({
        title: isNew ? "Add this student?" : "Save these changes?",
        message: (
          <>
            <p>
              These fee changes will be saved for <span className="font-medium text-ink-800">{form.name.trim()}</span>:
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-700">
              {changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p className="mt-2">Fee vouchers already made do not change.</p>
          </>
        ),
        confirmLabel: isNew ? "Add student" : "Save changes",
      });
      if (!ok) return;
    }

    setBusy(true);
    try {
      const student: Partial<Student> = {
        id: studentId ?? "",
        name: form.name.trim(),
        admissionNo: form.admissionNo.trim(),
        rollNo: form.rollNo.trim(),
        gender: form.gender,
        dob: form.dob,
        admissionDate: form.admissionDate,
        feeStart: form.feeStart,
        classId: form.classId,
        section: form.section,
        fatherName: form.fatherName.trim(),
        motherName: form.motherName.trim(),
        phone: form.phone.trim(),
        phone2: form.phone2.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        familyCode: form.familyCode.trim(),
        status: isNew ? "active" : form.status,
        notes: form.notes.trim(),
      };
      const id = await api.saveStudent({ student, concessions, chargeOnceHeads, fees: ownFees });
      if (isNew) toast.success(`${student.name} has been added.`, { label: "Open profile", run: () => go("student", { id }) });
      else toast.success("Changes saved.");
      bumpData();
      onSaved?.(id);
      onClose();
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (loading) body = <LoadingBlock />;
  else if (loadError) body = <Notice tone="error" title="This form could not be opened">{loadError}</Notice>;
  else
    body = (
      <div className="space-y-6">
        <FormSection title="Student">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Student name" required error={errors.name} className="col-span-2">
              <Input autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Full name" />
            </Field>
            <Field label="Admission no." hint={isNew ? "Next free number. You can change it." : undefined}>
              <Input value={form.admissionNo} onChange={(e) => set("admissionNo", e.target.value)} />
            </Field>
            <Field label="Roll no.">
              <Input value={form.rollNo} onChange={(e) => set("rollNo", e.target.value)} />
            </Field>
            <Field label="Gender">
              <Select value={form.gender} onChange={(e) => set("gender", e.target.value)}>
                <option value="">Not chosen</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                {form.gender && form.gender !== "Male" && form.gender !== "Female" && <option value={form.gender}>{form.gender}</option>}
              </Select>
            </Field>
            <Field label="Date of birth">
              <Input type="date" value={form.dob} onChange={(e) => set("dob", e.target.value)} />
            </Field>
            <Field label="Admission date">
              <Input type="date" value={form.admissionDate} onChange={(e) => changeAdmissionDate(e.target.value)} />
            </Field>
            <Field label="Fees start from" hint="No fee vouchers are made before this month.">
              <Input
                type="month"
                value={form.feeStart}
                onChange={(e) => {
                  setFeeStartTouched(true);
                  set("feeStart", e.target.value);
                }}
              />
            </Field>
          </div>
        </FormSection>

        <FormSection title="Class">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Class" required error={errors.classId}>
              <Select value={form.classId} onChange={(e) => changeClass(e.target.value)}>
                <option value="">Choose a class</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Section" hint={form.classId && !sectionOptions.length ? "This class has no sections." : undefined}>
              <Select value={form.section} onChange={(e) => set("section", e.target.value)} disabled={!sectionOptions.length}>
                <option value="">No section</option>
                {sectionOptions.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
            {!classes.length && (
              <p className="self-center text-xs text-ink-500">No classes yet. Add them first in Classes and fees.</p>
            )}
          </div>
        </FormSection>

        <FormSection title="Family">
          <div className="grid grid-cols-3 gap-4">
            <Field label="Father / guardian name">
              <Input value={form.fatherName} onChange={(e) => set("fatherName", e.target.value)} />
            </Field>
            <Field label="Mother name">
              <Input value={form.motherName} onChange={(e) => set("motherName", e.target.value)} />
            </Field>
            <Field label="Family code" hint="Same code for brothers and sisters">
              <Input value={form.familyCode} onChange={(e) => set("familyCode", e.target.value)} placeholder="For example KHAN-01" />
            </Field>
            <Field label="Phone" hint="Used for WhatsApp reminders">
              <Input value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="0300 1234567" inputMode="tel" />
            </Field>
            <Field label="Second phone">
              <Input value={form.phone2} onChange={(e) => set("phone2", e.target.value)} inputMode="tel" />
            </Field>
            <Field label="Email" error={errors.email}>
              <Input value={form.email} onChange={(e) => set("email", e.target.value)} inputMode="email" />
            </Field>
            <Field label="Address" className="col-span-3">
              <Input value={form.address} onChange={(e) => set("address", e.target.value)} />
            </Field>
          </div>
        </FormSection>

        {!isNew && (
          <FormSection title="Status" hint="Students who left or passed out do not get new monthly fee vouchers.">
            <div className="grid grid-cols-3 gap-4">
              <Select value={form.status} onChange={(e) => set("status", e.target.value as StudentStatus)}>
                <option value="active">Studying</option>
                <option value="left">Left school</option>
                <option value="graduated">Passed out</option>
              </Select>
            </div>
          </FormSection>
        )}

        <FormSection title="Notes">
          <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Anything the office should remember" />
        </FormSection>

        <FormSection
          title="This student's monthly fees"
          hint={
            isNew
              ? "Filled in from the class fees. Change an amount if this student pays a different fee. The student keeps these amounts when the class fee changes later."
              : "The student keeps these amounts when the class fee changes. They go up only at year-end promotion, or when you change them here."
          }
        >
          {monthlyHeads.length === 0 ? (
            <p className="text-sm text-ink-500">No monthly fees are set up yet.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border border-ink-200">
              {monthlyHeads.map((h) => {
                const amount = ownAmount(h.id);
                const classFee = feeFor(h.id);
                const err = errors[`f:${h.id}`];
                let compare = "";
                if (!form.classId) compare = isNew ? "Choose a class to fill in the class fee" : "";
                else if (isNew) compare = classFee > 0 ? (amount === classFee ? "Class fee" : `Class fee is ${money(classFee)}`) : "This class has no amount for this fee";
                else if (classFee > 0 && amount !== classFee) compare = `New admissions pay ${money(classFee)}`;
                const hint = [feeMonthsHint(h), compare].filter(Boolean).join(". ");
                return (
                  <div key={h.id} className="border-t border-ink-100 px-4 py-2.5 first:border-t-0">
                    <div className="grid grid-cols-[minmax(0,1fr)_180px] items-center gap-4">
                      <div className="min-w-0 leading-tight">
                        <p className="truncate text-sm font-medium text-ink-800">{h.name}</p>
                        {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
                      </div>
                      <MoneyInput label={`${h.name} monthly amount`} value={own[h.id] ?? ""} onChange={(v) => setOwnFee(h.id, v)} />
                    </div>
                    {err && <p className="mt-1.5 text-xs text-brand-700">{err}</p>}
                  </div>
                );
              })}
              <div className="flex items-center justify-between gap-4 border-t border-ink-200 bg-ink-50 px-4 py-2.5 text-sm">
                <span className="text-ink-600">Usual monthly fee, before concessions</span>
                <span className="num font-semibold text-ink-900">{money(usualMonthly)}</span>
              </div>
            </div>
          )}
        </FormSection>

        <FormSection
          title="Concessions"
          hint="Leave empty for the full fee. A concession is taken off this student's own fee on every monthly fee voucher from now on."
        >
          {monthlyHeads.length === 0 ? (
            <p className="text-sm text-ink-500">No monthly fees are set up yet.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border border-ink-200">
              <div className="grid grid-cols-[minmax(0,1.3fr)_128px_128px_minmax(0,1.3fr)] gap-3 bg-ink-50 px-4 py-2 text-xs font-medium text-ink-500">
                <span>Fee</span>
                <span>Type</span>
                <span>Concession</span>
                <span>Reason</span>
              </div>
              {monthlyHeads.map((h) => {
                const d = conc[h.id] ?? { kind: "percent" as const, value: "", reason: "" };
                const fee = ownAmount(h.id);
                const parsed = parseDraft(d);
                const after =
                  parsed.value > 0 && !parsed.error && fee > 0
                    ? d.kind === "percent"
                      ? Math.round((fee * (100 - parsed.value)) / 100)
                      : Math.max(0, fee - parsed.value)
                    : null;
                const err = errors[`c:${h.id}`];
                return (
                  <div key={h.id} className="border-t border-ink-100 px-4 py-3">
                    <div className="grid grid-cols-[minmax(0,1.3fr)_128px_128px_minmax(0,1.3fr)] items-center gap-3">
                      <div className="min-w-0 leading-tight">
                        <p className="truncate text-sm font-medium text-ink-800">{h.name}</p>
                        <p className="mt-0.5 text-xs text-ink-500">
                          {fee > 0 ? (
                            <>
                              Own fee <span className="num">{money(fee)}</span>
                              {after !== null && (
                                <span className="text-emerald-700">
                                  , pays <span className="num">{money(after)}</span>
                                </span>
                              )}
                            </>
                          ) : !form.classId && isNew ? (
                            "Choose a class to see the fee"
                          ) : (
                            "This student does not pay this fee"
                          )}
                        </p>
                      </div>
                      <Select
                        aria-label={`${h.name} concession type`}
                        value={d.kind}
                        onChange={(e) => setDraft(h.id, { kind: e.target.value as "percent" | "fixed", value: "" })}
                      >
                        <option value="percent">Percent</option>
                        <option value="fixed">Fixed amount</option>
                      </Select>
                      {d.kind === "percent" ? (
                        <div className="relative">
                          <Input
                            aria-label={`${h.name} concession percent`}
                            value={d.value}
                            inputMode="numeric"
                            placeholder="0"
                            className="num pr-8 text-right"
                            onChange={(e) => setDraft(h.id, { value: e.target.value.replace(/[^\d]/g, "").slice(0, 3) })}
                          />
                          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-ink-400">%</span>
                        </div>
                      ) : (
                        <MoneyInput label={`${h.name} concession amount`} value={d.value} onChange={(v) => setDraft(h.id, { value: v })} />
                      )}
                      <Input
                        aria-label={`${h.name} concession reason`}
                        value={d.reason}
                        onChange={(e) => setDraft(h.id, { reason: e.target.value })}
                        placeholder="For example: teacher's child"
                      />
                    </div>
                    {err && <p className="mt-1.5 text-xs text-brand-700">{err}</p>}
                  </div>
                );
              })}
            </div>
          )}
        </FormSection>

        {isNew && onceHeads.length > 0 && (
          <FormSection title="One-time fees" hint="Tick the fees to charge on this student's next fee voucher.">
            <div className="space-y-2">
              {onceHeads.map((h) => {
                const amount = feeFor(h.id);
                return (
                  <div key={h.id} className="flex items-center justify-between gap-3 rounded-lg border border-ink-200 px-4 py-2.5">
                    <Checkbox
                      checked={amount > 0 && once.includes(h.id)}
                      disabled={!amount}
                      onChange={(v) => setOnce((o) => (v ? [...o.filter((x) => x !== h.id), h.id] : o.filter((x) => x !== h.id)))}
                      label={h.name}
                    />
                    <span className={cn("text-sm", amount ? "num font-medium text-ink-800" : "text-xs text-ink-400")}>
                      {!form.classId ? "Choose a class first" : amount ? money(amount) : "No amount set for this class"}
                    </span>
                  </div>
                );
              })}
            </div>
          </FormSection>
        )}
      </div>
    );

  return (
    <Modal
      open={open}
      onClose={() => void requestClose()}
      size="lg"
      title={isNew ? "Add student" : "Edit student"}
      subtitle={isNew ? "Fields marked * are needed. Everything else can be added later." : form.name || undefined}
      footer={
        <>
          {saveError && <p className="mr-auto text-sm text-brand-700">{saveError}</p>}
          <Button variant="ghost" onClick={() => void requestClose()} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={isNew ? UserPlus : undefined}
            loading={busy}
            disabled={loading || !!loadError}
            onClick={() => void save()}
          >
            {isNew ? "Save student" : "Save changes"}
          </Button>
        </>
      }
    >
      {body}
    </Modal>
  );
}
