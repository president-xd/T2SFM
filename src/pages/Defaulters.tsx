// Defaulters: students who still owe fee, with WhatsApp reminders, printing and Excel.
import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AlertTriangle, FileSpreadsheet, FileText, MessageCircle, Printer, Users, Wallet } from "lucide-react";
import { api, errorText, type DefaulterRow } from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { useDocPrinters } from "../lib/docs";
import { useReportTools } from "../lib/tools";
import { fillTemplate, fmtDate, major, money, STATUS_LABELS, toMinor, whatsappLink } from "../lib/format";
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  FootCell,
  IconButton,
  Input,
  MoneyInput,
  Notice,
  PageHeader,
  Select,
  StatCard,
  Switch,
  Toolbar,
  useToast,
  type Column,
} from "../components/ui";

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

export function DefaultersPage() {
  const { can, go, settings, campus } = useApp();
  const toast = useToast();
  const { printVouchers } = useDocPrinters();
  const { exportExcel, printReport } = useReportTools();

  const [classId, setClassId] = useState("");
  const [section, setSection] = useState("");
  const [minAmount, setMinAmount] = useState("");
  const [minMonths, setMinMonths] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [includeLeft, setIncludeLeft] = useState(false);
  const [printing, setPrinting] = useState(false);
  const dMinAmount = useDebounced(minAmount, 400);
  const dMinMonths = useDebounced(minMonths, 400);

  const minBalance = toMinor(dMinAmount);
  const amountBad = Number.isNaN(toMinor(minAmount));
  const minVouchers = Math.max(0, parseInt(dMinMonths, 10) || 0);

  const classes = useLoad(() => api.listClasses(), []);
  const list = useLoad(
    () =>
      api.reportDefaulters({
        classId,
        section,
        minBalance: Number.isNaN(minBalance) ? 0 : minBalance,
        minVouchers,
        onlyOverdue,
        includeInactive: includeLeft,
      }),
    [classId, section, minBalance, minVouchers, onlyOverdue, includeLeft],
  );
  const rows = list.data ?? [];
  const total = rows.reduce((t, r) => t + r.balance, 0);
  const neverPaid = rows.filter((r) => !r.lastPaymentDate).length;

  const cls = classes.data?.find((c) => c.id === classId);
  const sections = (cls?.sections ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const classText = (r: DefaulterRow) => [r.className, r.section].filter(Boolean).join(" ");
  const filterText = [
    cls ? [cls.name, section].filter(Boolean).join(" ") : "All classes",
    !Number.isNaN(minBalance) && minBalance > 0 && `owing at least ${money(minBalance)}`,
    minVouchers > 0 && `${minVouchers} or more unpaid months`,
    onlyOverdue && "only overdue vouchers",
    includeLeft && "including students who left",
  ]
    .filter(Boolean)
    .join(", ");

  const reminderLink = (r: DefaulterRow) => {
    const text = fillTemplate(settings.reminder_template ?? "", {
      guardian: r.fatherName || "Parent",
      student: r.name,
      class: r.className,
      amount: money(r.balance),
      school: settings.school_name ?? "",
      campus: campus.name,
    });
    return whatsappLink(r.phone, text, settings.phone_country_code);
  };

  const remind = async (link: string) => {
    try {
      await openUrl(link);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const printUnpaidVouchers = async () => {
    setPrinting(true);
    try {
      const order = new Map(rows.map((r, i) => [r.studentId, i]));
      const invoices = await api.listInvoices({ status: onlyOverdue ? "overdue" : "unpaid" });
      const ids = invoices
        .filter((i) => order.has(i.studentId))
        .sort((a, b) => order.get(a.studentId)! - order.get(b.studentId)! || a.period.localeCompare(b.period))
        .map((i) => i.id);
      if (!ids.length) toast.info("There are no unpaid fee vouchers to print for these students.");
      else await printVouchers(ids);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setPrinting(false);
    }
  };

  const printList = () =>
    printReport({
      title: "Fee defaulters",
      subtitle: filterText,
      landscape: true,
      columns: [
        { header: "Student" },
        { header: "Father / guardian" },
        { header: "Admission no." },
        { header: "Class" },
        { header: "Phone" },
        { header: "Unpaid months" },
        { header: "Last paid" },
        { header: "Still due", align: "right" },
      ],
      rows: rows.map((r) => [
        r.status !== "active" ? `${r.name} (${STATUS_LABELS[r.status] ?? r.status})` : r.name,
        r.fatherName,
        r.admissionNo,
        classText(r),
        r.phone,
        r.unpaidMonths,
        r.lastPaymentDate ? fmtDate(r.lastPaymentDate) : "Never",
        money(r.balance),
      ]),
      totals: [`Total, ${plural(rows.length, "student")}`, "", "", "", "", "", "", money(total)],
      summary: [
        ["Defaulters", String(rows.length)],
        ["Total still due", money(total)],
        ["Never paid", String(neverPaid)],
      ],
    });

  const exportRows = () =>
    exportExcel({
      fileName: "Fee defaulters",
      title: "Fee defaulters",
      subtitle: filterText,
      columns: ["Student", "Father / guardian", "Admission no.", "Class", "Section", "Phone", "Unpaid months", "Unpaid vouchers", "Last paid", "Still due", "Status"],
      rows: rows.map((r) => [
        r.name,
        r.fatherName,
        r.admissionNo,
        r.className,
        r.section,
        r.phone,
        r.unpaidMonths,
        r.unpaidVouchers,
        r.lastPaymentDate ? fmtDate(r.lastPaymentDate) : "Never",
        major(r.balance),
        STATUS_LABELS[r.status] ?? r.status,
      ]),
    });

  const columns: Column<DefaulterRow>[] = [
    {
      key: "student",
      header: "Student",
      sortValue: (r) => r.name.toLowerCase(),
      cell: (r) => (
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium text-ink-900">
            <span className="truncate">{r.name}</span>
            {r.status !== "active" && <Badge tone="amber">{STATUS_LABELS[r.status] ?? r.status}</Badge>}
          </p>
          {r.fatherName && <p className="truncate text-xs text-ink-500">{r.fatherName}</p>}
        </div>
      ),
    },
    { key: "adm", header: "Admission no.", sortValue: (r) => r.admissionNo, cell: (r) => r.admissionNo },
    { key: "class", header: "Class and section", sortValue: (r) => classText(r), cell: (r) => <span className="whitespace-nowrap">{classText(r)}</span> },
    { key: "phone", header: "Phone", cell: (r) => <span className="whitespace-nowrap">{r.phone || <span className="text-ink-300">Not added</span>}</span> },
    {
      key: "months",
      header: "Unpaid months",
      sortValue: (r) => r.unpaidVouchers,
      className: "min-w-[180px] max-w-[300px] whitespace-normal",
      cell: (r) => <span className="text-[13px] leading-snug">{r.unpaidMonths || <span className="text-ink-400">Not on a voucher yet</span>}</span>,
    },
    {
      key: "last",
      header: "Last paid",
      sortValue: (r) => r.lastPaymentDate,
      cell: (r) =>
        r.lastPaymentDate ? <span className="whitespace-nowrap">{fmtDate(r.lastPaymentDate)}</span> : <span className="font-medium text-amber-700">Never</span>,
    },
    {
      key: "due",
      header: "Still due",
      align: "right",
      sortValue: (r) => r.balance,
      cell: (r) => <span className="font-semibold text-brand-700">{money(r.balance)}</span>,
    },
  ];

  if (can("accountant")) {
    columns.push({
      key: "actions",
      header: "",
      align: "right",
      width: "88px",
      cell: (r) => {
        const link = reminderLink(r);
        return (
          <div className="flex justify-end gap-0.5">
            {link ? (
              <IconButton icon={MessageCircle} label="Send a WhatsApp reminder" onClick={() => void remind(link)} />
            ) : (
              <span title={r.phone ? "The phone number is not a valid mobile number" : "No phone number saved"}>
                <IconButton icon={MessageCircle} label="No mobile number for WhatsApp" disabled />
              </span>
            )}
            <IconButton icon={Wallet} label="Collect fee" onClick={() => go("collect", { id: r.studentId })} />
          </div>
        );
      },
    });
  }

  return (
    <div>
      <PageHeader
        title="Defaulters"
        subtitle={`Students who still owe fee. ${filterText}.`}
        actions={
          <>
            <Button icon={FileText} loading={printing} disabled={!rows.length} onClick={() => void printUnpaidVouchers()}>
              Print their unpaid vouchers
            </Button>
            <Button icon={Printer} disabled={!rows.length} onClick={printList}>
              Print list
            </Button>
            <Button icon={FileSpreadsheet} disabled={!rows.length} onClick={() => void exportRows()}>
              Export to Excel
            </Button>
          </>
        }
      />

      <div className="mb-6 grid grid-cols-3 gap-4">
        <StatCard label="Defaulters" value={rows.length} icon={Users} tone="amber" hint={neverPaid ? `${neverPaid} never paid` : undefined} />
        <StatCard label="Total still due" value={money(total)} icon={AlertTriangle} tone="brand" />
        <StatCard label="Average owed" value={money(rows.length ? Math.round(total / rows.length) : 0)} icon={Wallet} />
      </div>

      <Toolbar>
        <Field label="Class" className="w-[170px]">
          <Select
            value={classId}
            onChange={(e) => {
              setClassId(e.target.value);
              setSection("");
            }}
          >
            <option value="">All classes</option>
            {(classes.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Section" className="w-[130px]">
          <Select value={section} disabled={!sections.length} onChange={(e) => setSection(e.target.value)}>
            <option value="">All sections</option>
            {sections.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Owing at least" className="w-[170px]">
          <MoneyInput value={minAmount} onChange={setMinAmount} />
        </Field>
        <Field label="Unpaid months at least" className="w-[170px]">
          <Input type="number" min={0} step={1} value={minMonths} placeholder="0" onChange={(e) => setMinMonths(e.target.value)} />
        </Field>
      </Toolbar>

      <div className="mb-4 flex flex-wrap gap-x-8 gap-y-3">
        <div className="w-[260px]">
          <Switch checked={onlyOverdue} onChange={setOnlyOverdue} label="Only overdue vouchers" hint="Count only vouchers past their due date" />
        </div>
        <div className="w-[260px]">
          <Switch checked={includeLeft} onChange={setIncludeLeft} label="Include students who left" hint="Also show students who left or passed out" />
        </div>
      </div>

      {amountBad && (
        <div className="mb-4">
          <Notice tone="warning">Please type the amount as a number, for example 5000.</Notice>
        </div>
      )}
      {list.error && (
        <div className="mb-4">
          <Notice tone="error">{list.error}</Notice>
        </div>
      )}

      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.studentId}
          loading={list.loading && !list.data}
          onRowClick={(r) => go("student", { id: r.studentId })}
          maxHeight="max(380px, calc(100vh - 440px))"
          empty={<EmptyState icon={Users} title="No defaulters" text="No student owes fee with these filters." />}
          footer={
            <>
              <FootCell colSpan={6}>Total of {plural(rows.length, "student")}</FootCell>
              <FootCell align="right">{money(total)}</FootCell>
              {can("accountant") && <FootCell />}
            </>
          }
        />
      </Card>
    </div>
  );
}
