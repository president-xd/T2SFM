import { useState } from "react";
import { FileSpreadsheet, History } from "lucide-react";
import { api } from "../lib/api";
import { useApp, useDebounced, useLoad } from "../lib/app";
import { addMonths, currentPeriod, fmtDateTime, today } from "../lib/format";
import { useReportTools } from "../lib/tools";
import { Button, Card, DataTable, EmptyState, Field, Input, PageHeader, SearchBox, Select, Toolbar } from "../components/ui";

export function ActivityPage() {
  const { user, campuses } = useApp();
  const { exportExcel } = useReportTools();
  const [from, setFrom] = useState(`${addMonths(currentPeriod(), -1)}-01`);
  const [to, setTo] = useState(today());
  const [userId, setUserId] = useState("");
  const [campusId, setCampusId] = useState("");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const users = useLoad(() => api.listUserNames());
  const { data, loading } = useLoad(() => api.listActivity({ from, to, userId, campusId, search: q }), [from, to, userId, campusId, q]);
  const rows = data ?? [];

  return (
    <>
      <PageHeader
        title="Activity history"
        subtitle="Everything done in the app, by whom and when. This list cannot be changed."
        actions={
          <Button
            icon={FileSpreadsheet}
            onClick={() =>
              exportExcel({
                fileName: "Activity history",
                title: "Activity history",
                subtitle: `${from} to ${to}`,
                columns: ["When", "Person", "Campus", "What happened", "Details"],
                rows: rows.map((r) => [fmtDateTime(r.at), r.userName, r.campusName, r.action, r.details]),
              })
            }
          >
            Excel
          </Button>
        }
      />
      <Toolbar>
        <Field label="From">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Person" className="w-52">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Everyone</option>
            {(users.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </Select>
        </Field>
        {!user.homeCampus && campuses.length > 1 && (
          <Field label="Campus" className="w-52">
            <Select value={campusId} onChange={(e) => setCampusId(e.target.value)}>
              <option value="">All campuses</option>
              {campuses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <SearchBox value={search} onChange={setSearch} placeholder="Search" className="w-64" />
      </Toolbar>
      <Card padded={false}>
        <DataTable
          loading={loading}
          rows={rows}
          rowKey={(r) => r.id}
          maxHeight="calc(100vh - 290px)"
          empty={<EmptyState icon={History} title="Nothing found for these dates" />}
          columns={[
            { key: "at", header: "When", width: "190px", cell: (r) => <span className="whitespace-nowrap text-ink-500">{fmtDateTime(r.at)}</span> },
            { key: "who", header: "Person", width: "170px", cell: (r) => <span className="font-medium text-ink-800">{r.userName || "System"}</span> },
            ...(campuses.length > 1 ? [{ key: "campus", header: "Campus", width: "170px", cell: (r: (typeof rows)[number]) => r.campusName }] : []),
            { key: "what", header: "What happened", cell: (r) => r.action },
            { key: "details", header: "Details", cell: (r) => <span className="text-ink-500">{r.details}</span> },
          ]}
        />
      </Card>
    </>
  );
}
