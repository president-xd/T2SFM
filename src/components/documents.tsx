// Printed documents: receipts, fee vouchers, account statements and report pages.
// Sizes are in millimetres so the preview matches the paper.
import type { ReactNode } from "react";
import logoUrl from "../assets/logo.png";
import type { Campus, LedgerEntry, ReceiptDoc, Settings, StudentAccount, VoucherDoc } from "../lib/api";
import { fmtDate, fmtDateTime, methodLabel, money, periodLong } from "../lib/format";
import { amountInWords } from "../lib/print";

const border = "1px solid #c9c9cf";
const brand = "#d8182a";

export function DocHeader({ school, campus, compact }: { school: string; campus: Campus; compact?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: compact ? "2.5mm" : "4mm", borderBottom: `2px solid ${brand}`, paddingBottom: compact ? "1.5mm" : "2.5mm" }}>
      <img src={logoUrl} alt="" style={{ height: compact ? "11mm" : "16mm", width: "auto" }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="serif" style={{ fontSize: compact ? "15px" : "21px", fontWeight: 600, color: brand, lineHeight: 1.1 }}>
          {school}
        </div>
        <div style={{ fontSize: compact ? "9.5px" : "11.5px", fontWeight: 600, marginTop: "0.5mm" }}>{campus.name}</div>
        {!compact && (
          <div style={{ fontSize: "9.5px", color: "#555" }}>
            {[campus.address, campus.phone].filter(Boolean).join("   |   ")}
          </div>
        )}
      </div>
    </div>
  );
}

function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "2.5mm 0 2mm" }}>
      <span style={{ background: brand, color: "#fff", fontWeight: 600, fontSize: "10px", letterSpacing: "0.08em", padding: "1mm 3mm", borderRadius: "1mm" }}>
        {children}
      </span>
      {sub && <span style={{ fontSize: "9.5px", color: "#444", fontWeight: 600 }}>{sub}</span>}
    </div>
  );
}

function Grid({ items, cols = 2 }: { items: [string, ReactNode][]; cols?: number }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: "1mm 4mm", margin: "1.5mm 0" }}>
      {items.map(([k, v]) => (
        <div key={k} style={{ fontSize: "10px" }}>
          <span style={{ color: "#666" }}>{k}: </span>
          <b>{v || "-"}</b>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- receipt

function ReceiptCopy({ doc, school, campus, settings, copy, thermal }: { doc: ReceiptDoc; school: string; campus: Campus; settings: Settings; copy?: string; thermal?: boolean }) {
  const p = doc.payment;
  const s = doc.student;
  const due = doc.balanceAfter;
  return (
    <div style={{ position: "relative", padding: thermal ? 0 : "1mm 0" }}>
      {p.voided && (
        <div style={{ position: "absolute", top: "35%", left: 0, right: 0, textAlign: "center", fontSize: "44px", fontWeight: 700, color: "rgba(216,24,42,0.18)", transform: "rotate(-12deg)" }}>
          CANCELLED
        </div>
      )}
      <DocHeader school={school} campus={campus} compact={thermal} />
      <Title sub={copy}>FEE RECEIPT</Title>
      <Grid
        cols={thermal ? 1 : 2}
        items={[
          ["Receipt no.", p.receiptNo],
          ["Date", fmtDate(p.date)],
          ["Student", s.name],
          ["Father / guardian", s.fatherName],
          ["Admission no.", s.admissionNo],
          ["Class", [doc.className, s.section].filter(Boolean).join(" ")],
        ]}
      />
      <table style={{ marginTop: "1.5mm" }}>
        <thead>
          <tr style={{ background: "#f4f4f6" }}>
            <th style={{ border }}>Details</th>
            <th style={{ border }} className="right">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l, i) => (
            <tr key={i}>
              <td style={{ border }}>{l.label}</td>
              <td style={{ border }} className="right num">
                {money(l.amount)}
              </td>
            </tr>
          ))}
          <tr>
            <td style={{ border, fontWeight: 700 }}>Total received</td>
            <td style={{ border, fontWeight: 700, fontSize: "12px" }} className="right num">
              {money(p.amount)}
            </td>
          </tr>
        </tbody>
      </table>
      <div style={{ fontSize: "9.5px", margin: "1.5mm 0", fontStyle: "italic" }}>{amountInWords(p.amount, settings.currency ?? "")}</div>
      <Grid
        cols={thermal ? 1 : 2}
        items={[
          ["Paid by", methodLabel(p.method) + (p.reference ? ` (${p.reference})` : "")],
          ...(p.bankLabel ? ([["Paid into", p.bankLabel]] as [string, ReactNode][]) : []),
          ["Received by", p.receivedByName],
          [due > 0 ? "Still due after this payment" : due < 0 ? "Paid in advance" : "Balance", due === 0 ? "Nothing due" : money(Math.abs(due))],
        ]}
      />
      {p.voided && <div style={{ color: brand, fontSize: "10px", fontWeight: 600 }}>This receipt was cancelled. Reason: {p.voidReason}</div>}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: thermal ? "4mm" : "6mm", fontSize: "9.5px", color: "#555" }}>
        <span>{settings.receipt_footer}</span>
        {!thermal && <span style={{ borderTop: "1px solid #888", padding: "0.5mm 6mm 0", color: "#333" }}>Signature and stamp</span>}
      </div>
    </div>
  );
}

export function ReceiptDocument({ doc, school, campus, settings }: { doc: ReceiptDoc; school: string; campus: Campus; settings: Settings }) {
  if (settings.receipt_size === "thermal") {
    return <ReceiptCopy doc={doc} school={school} campus={campus} settings={settings} thermal />;
  }
  return (
    <div style={{ height: "277mm", display: "flex", flexDirection: "column" }}>
      <div style={{ flex: 1 }}>
        <ReceiptCopy doc={doc} school={school} campus={campus} settings={settings} copy="Parent copy" />
      </div>
      <div style={{ borderTop: "1px dashed #999", margin: "3mm 0", position: "relative" }}>
        <span style={{ position: "absolute", left: "50%", top: "-2.2mm", transform: "translateX(-50%)", background: "#fff", padding: "0 2mm", fontSize: "8px", color: "#888" }}>
          cut here
        </span>
      </div>
      <div style={{ flex: 1 }}>
        <ReceiptCopy doc={doc} school={school} campus={campus} settings={settings} copy="School copy" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- fee voucher (3 copies, A4 landscape)

function VoucherCopy({ doc, school, campus, settings, copy }: { doc: VoucherDoc; school: string; campus: Campus; settings: Settings; copy: string }) {
  const inv = doc.invoice;
  const s = doc.student;
  const items = doc.items.filter((i) => i.amount !== 0);
  const accounts = (doc.bankAccounts ?? []).filter((a) => a.active !== false);
  const late =
    doc.lateFeeMode === "fixed" && doc.lateFee > 0
      ? `${money(doc.payable + doc.lateFee)}`
      : doc.lateFeeMode === "per_day" && doc.lateFee > 0
        ? `${money(doc.payable)} plus ${money(doc.lateFee)} per day`
        : null;
  return (
    <div style={{ border, borderRadius: "1.5mm", padding: "3mm", height: "100%", display: "flex", flexDirection: "column", boxSizing: "border-box" }}>
      <DocHeader school={school} campus={campus} compact />
      <Title sub={copy}>FEE VOUCHER</Title>
      {accounts.length > 0 ? (
        <div style={{ fontSize: "9px", background: "#f6f6f8", padding: "1.2mm 2mm", borderRadius: "1mm", marginBottom: "1.5mm", lineHeight: 1.3 }}>
          <div style={{ fontWeight: 700 }}>Pay at</div>
          {accounts.map((a, i) => (
            <div key={a.id} style={{ marginTop: i === 0 ? "0.3mm" : "1mm" }}>
              <div style={{ fontWeight: 700 }}>{[a.bankName, a.branch].filter(Boolean).join(", ")}</div>
              {a.accountTitle && (
                <div>
                  <span style={{ color: "#666" }}>Account title: </span>
                  <b>{a.accountTitle}</b>
                </div>
              )}
              <div>
                <span style={{ color: "#666" }}>Account no.: </span>
                <b>{a.accountNumber}</b>
              </div>
              {a.iban && (
                <div>
                  <span style={{ color: "#666" }}>IBAN: </span>
                  <b>{a.iban}</b>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        campus.bankDetails && (
          <div style={{ fontSize: "9px", background: "#f6f6f8", padding: "1.2mm 2mm", borderRadius: "1mm", whiteSpace: "pre-line", marginBottom: "1.5mm" }}>
            {campus.bankDetails}
          </div>
        )
      )}
      <Grid
        cols={1}
        items={[
          ["Voucher no.", inv.number],
          ["Fee month", periodLong(inv.period)],
          ["Student", s.name],
          ["Father / guardian", s.fatherName],
          ["Admission no.", s.admissionNo],
          ["Class", [inv.className, s.section].filter(Boolean).join(" ")],
          ["Issue date", fmtDate(inv.issueDate)],
        ]}
      />
      <table style={{ marginTop: "1mm" }}>
        <thead>
          <tr style={{ background: "#f4f4f6" }}>
            <th style={{ border, fontSize: "9.5px" }}>Fee</th>
            <th style={{ border, fontSize: "9.5px" }} className="right">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td style={{ border, fontSize: "9.5px" }}>{i.description}</td>
              <td style={{ border, fontSize: "9.5px" }} className="right num">
                {money(i.amount)}
              </td>
            </tr>
          ))}
          <tr>
            <td style={{ border, fontSize: "9.5px" }}>This month</td>
            <td style={{ border, fontSize: "9.5px", fontWeight: 600 }} className="right num">
              {money(inv.total)}
            </td>
          </tr>
          {doc.previousBalance !== 0 && (
            <tr>
              <td style={{ border, fontSize: "9.5px" }}>{doc.previousBalance > 0 ? "Previous dues" : "Less: already paid"}</td>
              <td style={{ border, fontSize: "9.5px" }} className="right num">
                {money(doc.previousBalance)}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div style={{ marginTop: "2mm", border: `1.5px solid ${brand}`, borderRadius: "1mm", padding: "1.5mm 2mm" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px" }}>
          <span>
            Pay by <b>{fmtDate(inv.dueDate)}</b>
          </span>
          <b className="num" style={{ fontSize: "12px" }}>
            {money(doc.payable)}
          </b>
        </div>
        {late && (
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "9.5px", color: "#444", marginTop: "0.5mm" }}>
            <span>After due date</span>
            <b className="num">{late}</b>
          </div>
        )}
      </div>
      {inv.note && <div style={{ fontSize: "8.5px", color: "#555", fontWeight: 600, marginTop: "1.5mm" }}>{inv.note}</div>}
      <div style={{ fontSize: "8.5px", color: "#555", marginTop: inv.note ? "1mm" : "1.5mm" }}>{settings.voucher_note}</div>
      <div style={{ flex: 1 }} />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "8.5px", color: "#444", marginTop: "5mm" }}>
        <span style={{ borderTop: "1px solid #888", padding: "0.5mm 3mm 0" }}>Officer</span>
        <span style={{ borderTop: "1px solid #888", padding: "0.5mm 3mm 0" }}>Cashier / stamp</span>
      </div>
    </div>
  );
}

export function VoucherDocument({ docs, school, campus, settings }: { docs: VoucherDoc[]; school: string; campus: Campus; settings: Settings }) {
  return (
    <>
      {docs.map((d, i) => (
        <div key={d.invoice.id} className={i < docs.length - 1 ? "print-page-break" : undefined} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "4mm", height: "190mm", marginBottom: i < docs.length - 1 ? "6mm" : 0 }}>
          {["Bank copy", "School copy", "Parent copy"].map((c) => (
            <VoucherCopy key={c} doc={d} school={school} campus={d.campus?.name ? d.campus : campus} settings={settings} copy={c} />
          ))}
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- account statement

export function StatementDocument({
  account,
  studentName,
  fatherName,
  admissionNo,
  className,
  school,
  campus,
}: {
  account: StudentAccount;
  studentName: string;
  fatherName: string;
  admissionNo: string;
  className: string;
  school: string;
  campus: Campus;
}) {
  const rows: LedgerEntry[] = account.ledger;
  return (
    <div>
      <DocHeader school={school} campus={campus} />
      <Title sub={`Printed ${fmtDateTime(Date.now())}`}>FEE ACCOUNT STATEMENT</Title>
      <Grid items={[["Student", studentName], ["Father / guardian", fatherName], ["Admission no.", admissionNo], ["Class", className]]} />
      <table style={{ marginTop: "2mm" }}>
        <thead>
          <tr style={{ background: "#f4f4f6" }}>
            {["Date", "Details", "Reference", "Charged", "Paid", "Balance"].map((h, i) => (
              <th key={h} style={{ border }} className={i >= 3 ? "right" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="avoid-break">
              <td style={{ border, whiteSpace: "nowrap" }}>{fmtDate(r.date)}</td>
              <td style={{ border }}>{r.description}</td>
              <td style={{ border }}>{r.reference}</td>
              <td style={{ border }} className="right num">
                {r.debit ? money(r.debit) : ""}
              </td>
              <td style={{ border }} className="right num">
                {r.credit ? money(r.credit) : ""}
              </td>
              <td style={{ border }} className="right num">
                {money(r.balance)}
              </td>
            </tr>
          ))}
          <tr style={{ fontWeight: 700 }}>
            <td style={{ border }} colSpan={3}>
              Total
            </td>
            <td style={{ border }} className="right num">
              {money(account.billed)}
            </td>
            <td style={{ border }} className="right num">
              {money(account.paid)}
            </td>
            <td style={{ border }} className="right num">
              {money(account.balance)}
            </td>
          </tr>
        </tbody>
      </table>
      <p style={{ marginTop: "3mm", fontSize: "11px" }}>
        {account.balance > 0
          ? `Amount due: ${money(account.balance)}`
          : account.balance < 0
            ? `Paid in advance: ${money(-account.balance)}`
            : "All fees are paid. Nothing is due."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- generic report

export interface ReportColumn {
  header: string;
  align?: "right";
}

export function ReportDocument({
  title,
  subtitle,
  columns,
  rows,
  totals,
  school,
  campus,
  printedBy,
  summary,
}: {
  title: string;
  subtitle?: string;
  columns: ReportColumn[];
  rows: ReactNode[][];
  totals?: ReactNode[];
  school: string;
  campus: Campus;
  printedBy: string;
  summary?: [string, ReactNode][];
}) {
  return (
    <div>
      <DocHeader school={school} campus={campus} />
      <Title sub={subtitle}>{title.toUpperCase()}</Title>
      {summary && summary.length > 0 && <Grid cols={3} items={summary} />}
      <table style={{ marginTop: "2mm" }}>
        <thead>
          <tr style={{ background: "#f4f4f6" }}>
            {columns.map((c) => (
              <th key={c.header} style={{ border }} className={c.align === "right" ? "right" : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="avoid-break">
              {r.map((cell, j) => (
                <td key={j} style={{ border }} className={columns[j]?.align === "right" ? "right num" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
          {totals && (
            <tr style={{ fontWeight: 700, background: "#fafafa" }}>
              {totals.map((cell, j) => (
                <td key={j} style={{ border }} className={columns[j]?.align === "right" ? "right num" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      <div style={{ marginTop: "3mm", fontSize: "9px", color: "#666" }}>
        Printed on {fmtDateTime(Date.now())} by {printedBy}
      </div>
    </div>
  );
}
