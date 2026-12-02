// Home screen: today's and this month's money at a glance for the open campus,
// plus a side-by-side view of every campus for people who look after all of them.
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  FileText,
  Receipt,
  Table2,
  TrendingUp,
  Users,
  Wallet,
  WalletCards,
} from "lucide-react";
import { api, errorText, type CampusSummary, type Dashboard, type PaymentRow } from "../lib/api";
import { useApp, useLoad } from "../lib/app";
import { currentPeriod, fmtDate, major, methodLabel, money, periodLong, today } from "../lib/format";
import {
  Avatar,
  Badge,
  Button,
  Card,
  cn,
  DataTable,
  EmptyState,
  FootCell,
  LoadingBlock,
  Notice,
  PageHeader,
  StatCard,
  useToast,
  type Column,
} from "../components/ui";

// ---------------------------------------------------------------- shared chart (also used on the Reports screen)

// Chart colours follow the app theme: brand crimson for money collected, a light grey for money charged.
const COLLECTED_COLOR = "#d8182a"; // brand-600
const CHARGED_COLOR = "#cbcbd3"; // ink-300
const GRID_COLOR = "#eeeef1"; // ink-100
const AXIS_COLOR = "#e2e2e7"; // ink-200
const TICK_COLOR = "#6f6f7c"; // ink-500

/** Short label for chart axes: 120000 -> "120k", 1500000 -> "1.5M". Takes major units. */
export function shortMoney(value: number): string {
  const a = Math.abs(value);
  const trim = (x: number) => String(Math.round(x * 10) / 10);
  if (a >= 1_000_000) return `${trim(value / 1_000_000)}M`;
  if (a >= 1_000) return `${trim(value / 1_000)}k`;
  return String(Math.round(value));
}

export const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

export interface ChartMonth {
  period: string;
  label: string;
  /** Minor units. */
  billed: number;
  /** Minor units. */
  collected: number;
}

function LegendKey({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: color }} />
      {label}
    </span>
  );
}

function MonthTip({ month }: { month?: ChartMonth }) {
  if (!month) return null;
  const share = month.billed > 0 ? Math.round((month.collected / month.billed) * 100) : null;
  const row = (color: string, name: string, value: number) => (
    <div className="flex items-center gap-2 py-0.5">
      <span className="h-0.5 w-3 rounded-full" style={{ background: color }} />
      <span className="num font-semibold text-ink-900">{money(value)}</span>
      <span className="text-ink-500">{name}</span>
    </div>
  );
  return (
    <div className="rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-xs shadow-pop">
      <p className="mb-1 font-medium text-ink-800">{periodLong(month.period)}</p>
      {row(COLLECTED_COLOR, "collected", month.collected)}
      {row(CHARGED_COLOR, "charged", month.billed)}
      {share !== null && <p className="mt-1.5 text-ink-500">Collected {share}% of the amount charged</p>}
    </div>
  );
}

/** Grouped bars per month: charged (grey) next to collected (crimson). */
export function ChargedCollectedChart({ months, height = 260 }: { months: ChartMonth[]; height?: number }) {
  const data = months.map((m) => ({ ...m, short: m.label.split(" ")[0], billedMajor: major(m.billed), collectedMajor: major(m.collected) }));
  return (
    <div>
      <div className="mb-3 flex justify-end gap-4 text-xs text-ink-600">
        <LegendKey color={CHARGED_COLOR} label="Charged" />
        <LegendKey color={COLLECTED_COLOR} label="Collected" />
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} barGap={2} barCategoryGap="24%" margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID_COLOR} />
          <XAxis
            dataKey="short"
            interval={0}
            tickLine={false}
            axisLine={{ stroke: AXIS_COLOR }}
            tickMargin={8}
            tick={{ fill: TICK_COLOR, fontSize: 11 }}
          />
          <YAxis
            tickFormatter={shortMoney}
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            width={46}
            tick={{ fill: TICK_COLOR, fontSize: 11 }}
          />
          <Tooltip
            cursor={{ fill: "#f7f7f8" }}
            content={({ active, payload }) => (active ? <MonthTip month={payload?.[0]?.payload as ChartMonth | undefined} /> : null)}
          />
          <Bar dataKey="billedMajor" name="Charged" fill={CHARGED_COLOR} radius={[4, 4, 0, 0]} maxBarSize={16} animationDuration={500} />
          <Bar dataKey="collectedMajor" name="Collected" fill={COLLECTED_COLOR} radius={[4, 4, 0, 0]} maxBarSize={16} animationDuration={500} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------- dashboard

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function longDate(): string {
  return new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function paidWhen(p: PaymentRow): string {
  if (p.date === today() && p.createdAt) {
    return `Today, ${new Date(p.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  }
  return fmtDate(p.date);
}

/** A thin horizontal bar showing one value against the largest in the list. */
function Meter({ value, max, className }: { value: number; max: number; className: string }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ink-100">
      <div className={cn("h-full rounded-full", className)} style={{ width: `${pct}%` }} />
    </div>
  );
}

function ViewToggle({ value, onChange }: { value: "chart" | "table"; onChange: (v: "chart" | "table") => void }) {
  const item = (v: "chart" | "table", Icon: typeof Table2, label: string) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => onChange(v)}
      className={cn(
        "inline-flex h-7 w-8 items-center justify-center rounded-md transition-colors",
        value === v ? "bg-white text-ink-800 shadow-sm" : "text-ink-400 hover:text-ink-700",
      )}
    >
      <Icon size={16} />
    </button>
  );
  return (
    <div className="inline-flex rounded-lg bg-ink-100 p-0.5">
      {item("chart", BarChart3, "Show as chart")}
      {item("table", Table2, "Show as table")}
    </div>
  );
}

function MonthsCard({ months }: { months: ChartMonth[] }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const hasData = months.some((m) => m.billed !== 0 || m.collected !== 0);
  const first = months[0];
  const last = months[months.length - 1];
  const columns: Column<ChartMonth>[] = [
    { key: "month", header: "Month", cell: (m) => periodLong(m.period) },
    { key: "billed", header: "Charged", align: "right", cell: (m) => money(m.billed) },
    { key: "collected", header: "Collected", align: "right", cell: (m) => money(m.collected) },
  ];
  return (
    <Card
      title="Last 12 months"
      subtitle={first && last ? `Fees charged and collected, ${first.label} to ${last.label}` : undefined}
      actions={hasData ? <ViewToggle value={view} onChange={setView} /> : undefined}
      className="min-w-0 lg:col-span-2"
      padded={view === "chart" || !hasData}
    >
      {!hasData ? (
        <EmptyState
          icon={BarChart3}
          title="Nothing to show yet"
          text="Once fee vouchers are made and fees are collected, each month will appear here."
        />
      ) : view === "chart" ? (
        <ChargedCollectedChart months={months} />
      ) : (
        <DataTable columns={columns} rows={[...months].reverse()} rowKey={(m) => m.period} maxHeight="300px" />
      )}
    </Card>
  );
}

function DueByClassCard({ d }: { d: Dashboard }) {
  const { go } = useApp();
  const due = d.classes.filter((c) => c.outstanding > 0).sort((a, b) => b.outstanding - a.outstanding);
  const shown = due.slice(0, 7);
  const max = shown[0]?.outstanding ?? 0;
  return (
    <Card
      title="Still due by class"
      subtitle={due.length ? `${money(d.outstanding)} in total` : undefined}
      actions={
        due.length ? (
          <Button size="sm" variant="ghost" iconRight={ArrowRight} onClick={() => go("defaulters")}>
            Defaulters
          </Button>
        ) : undefined
      }
    >
      {due.length === 0 ? (
        <EmptyState icon={CheckCircle2} title="No fees due" text="Every student is up to date with their fees." />
      ) : (
        <div className="-mx-2 -my-1">
          {shown.map((c) => (
            <button
              key={c.classId || c.className}
              type="button"
              onClick={() => go("defaulters")}
              className="block w-full rounded-lg px-2 py-2 text-left transition-colors hover:bg-ink-50"
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-sm font-medium text-ink-800">{c.className}</span>
                <span className="num text-sm font-semibold whitespace-nowrap text-ink-900">{money(c.outstanding)}</span>
              </span>
              <span className="mt-1.5 flex items-center gap-3">
                <Meter value={c.outstanding} max={max} className="bg-amber-400" />
                <span className="w-24 shrink-0 text-right text-xs text-ink-500">{plural(c.defaulters, "student")}</span>
              </span>
            </button>
          ))}
          {due.length > shown.length && (
            <p className="px-2 pt-2 text-xs text-ink-500">
              and {due.length - shown.length} more {due.length - shown.length === 1 ? "class" : "classes"}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function MethodsCard({ d }: { d: Dashboard }) {
  const total = d.methods.reduce((s, m) => s + m.amount, 0);
  const max = d.methods[0] ? Math.max(...d.methods.map((m) => m.amount)) : 0;
  return (
    <Card title="This month by payment method" subtitle={periodLong(currentPeriod())}>
      {d.methods.length === 0 ? (
        <EmptyState icon={Wallet} title="No payments this month yet" text="Fees collected this month will be shown here by how they were paid." />
      ) : (
        <div className="space-y-4">
          {d.methods.map((m) => (
            <div key={m.method}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium text-ink-800">{methodLabel(m.method)}</span>
                <span className="num text-sm font-semibold whitespace-nowrap text-ink-900">{money(m.amount)}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-3">
                <Meter value={m.amount} max={max} className="bg-brand-500" />
                <span className="w-24 shrink-0 text-right text-xs text-ink-500">
                  {total > 0 ? `${Math.round((m.amount / total) * 100)}%, ` : ""}
                  {plural(m.count, "receipt")}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function LatestPaymentsCard({ payments }: { payments: PaymentRow[] }) {
  const { go } = useApp();
  return (
    <Card
      title="Latest payments"
      className="lg:col-span-2"
      padded={false}
      actions={
        <Button size="sm" variant="ghost" iconRight={ArrowRight} onClick={() => go("payments")}>
          All payments
        </Button>
      }
    >
      {payments.length === 0 ? (
        <EmptyState icon={Receipt} title="No payments yet" text="Fees you collect will appear here straight away." />
      ) : (
        <ul className="divide-y divide-ink-100">
          {payments.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => go("student", { id: p.studentId })}
                className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-ink-50"
              >
                <Avatar name={p.studentName} size={34} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-800">{p.studentName}</span>
                  <span className="block truncate text-xs text-ink-500">
                    Receipt {p.receiptNo}
                    {p.className ? `, ${p.className}${p.section ? ` ${p.section}` : ""}` : ""}, {methodLabel(p.method)}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="num block text-sm font-semibold text-ink-900">{money(p.amount)}</span>
                  <span className="block text-xs text-ink-500">{paidWhen(p)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function CampusesCard() {
  const { campus, switchCampus } = useApp();
  const toast = useToast();
  const [opening, setOpening] = useState<string | null>(null);
  const { data, error, loading } = useLoad(() => api.campusOverview(), []);
  const rows = data ?? [];
  const sum = (f: (c: CampusSummary) => number) => rows.reduce((s, c) => s + f(c), 0);

  const open = async (c: CampusSummary) => {
    setOpening(c.campusId);
    try {
      await switchCampus(c.campusId);
      toast.info(`Now showing ${c.campusName}.`);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setOpening(null);
    }
  };

  const columns: Column<CampusSummary>[] = [
    {
      key: "name",
      header: "Campus",
      cell: (c) => (
        <span className="inline-flex items-center gap-2 font-medium text-ink-800">
          {c.campusName}
          {c.campusId === campus.id && <Badge tone="red">Open now</Badge>}
        </span>
      ),
    },
    { key: "students", header: "Students", align: "right", cell: (c) => c.activeStudents.toLocaleString("en-US") },
    { key: "today", header: "Collected today", align: "right", cell: (c) => money(c.todayCollection) },
    { key: "month", header: "This month", align: "right", cell: (c) => money(c.monthCollection) },
    { key: "expenses", header: "Expenses this month", align: "right", cell: (c) => money(c.monthExpenses) },
    { key: "due", header: "Still due", align: "right", cell: (c) => money(c.outstanding) },
    { key: "defaulters", header: "Defaulters", align: "right", cell: (c) => c.defaulters.toLocaleString("en-US") },
    {
      key: "open",
      header: "",
      align: "right",
      width: "96px",
      cell: (c) =>
        c.campusId === campus.id ? null : (
          <Button size="sm" iconRight={ArrowRight} loading={opening === c.campusId} onClick={() => void open(c)}>
            Open
          </Button>
        ),
    },
  ];

  return (
    <Card title="All campuses at a glance" subtitle="Today and this month, side by side" padded={false}>
      {error ? (
        <div className="p-5">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(c) => c.campusId}
          loading={loading && !data}
          rowClassName={(c) => (c.campusId === campus.id ? "bg-brand-50/40" : undefined)}
          empty={<EmptyState title="No campuses found" />}
          footer={
            rows.length > 1 ? (
              <>
                <FootCell>All campuses</FootCell>
                <FootCell align="right">{sum((c) => c.activeStudents).toLocaleString("en-US")}</FootCell>
                <FootCell align="right">{money(sum((c) => c.todayCollection))}</FootCell>
                <FootCell align="right">{money(sum((c) => c.monthCollection))}</FootCell>
                <FootCell align="right">{money(sum((c) => c.monthExpenses))}</FootCell>
                <FootCell align="right">{money(sum((c) => c.outstanding))}</FootCell>
                <FootCell align="right">{sum((c) => c.defaulters).toLocaleString("en-US")}</FootCell>
                <FootCell />
              </>
            ) : undefined
          }
        />
      )}
    </Card>
  );
}

export function DashboardPage() {
  const { user, campus, campuses, go, can } = useApp();
  const { data: d, error, loading } = useLoad(() => api.dashboard(), []);
  const firstName = user.fullName.trim().split(/\s+/)[0] || user.username;
  const showCampuses = user.homeCampus === "" && campuses.length > 1;

  const header = (
    <PageHeader
      title={`${greeting()}, ${firstName}`}
      subtitle={`${campus.name ? `${campus.name}, ` : ""}${longDate()}`}
      actions={
        <>
          <Button icon={FileText} onClick={() => go("vouchers")}>
            Fee vouchers
          </Button>
          {can("accountant") && (
            <Button variant="primary" icon={Wallet} onClick={() => go("collect")}>
              Collect fee
            </Button>
          )}
        </>
      }
    />
  );

  if (!d) {
    return (
      <>
        {header}
        {error ? <Notice tone="error" title="The dashboard could not be loaded">{error}</Notice> : <LoadingBlock />}
      </>
    );
  }

  return (
    <>
      {header}
      {error && (
        <div className="mb-5">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className={cn("space-y-5 transition-opacity", loading && "opacity-70")}>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5">
          <StatCard
            label="Collected today"
            value={money(d.todayCollection)}
            hint={d.todayCount ? plural(d.todayCount, "receipt") : "No receipts yet today"}
            icon={Wallet}
            tone="brand"
          />
          <StatCard
            label="Collected this month"
            value={money(d.monthCollection)}
            hint={`of ${money(d.monthBilled)} charged this month`}
            icon={TrendingUp}
            tone="green"
          />
          <StatCard
            label="Still due"
            value={money(d.outstanding)}
            hint={d.defaulters ? plural(d.defaulters, "defaulter") : "Nobody owes fees"}
            icon={AlertTriangle}
            tone="amber"
            onClick={() => go("defaulters")}
          />
          <StatCard label="Students studying" value={d.activeStudents.toLocaleString("en-US")} hint="Currently enrolled" icon={Users} />
          <StatCard
            label="This month's expenses"
            value={money(d.monthExpenses)}
            hint={periodLong(currentPeriod())}
            icon={WalletCards}
            onClick={() => go("expenses")}
          />
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <MonthsCard months={d.monthly} />
          <DueByClassCard d={d} />
        </div>

        <div className="grid gap-5 lg:grid-cols-3">
          <LatestPaymentsCard payments={d.recentPayments} />
          <MethodsCard d={d} />
        </div>

        {showCampuses && <CampusesCard />}
      </div>
    </>
  );
}
