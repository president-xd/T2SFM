// Formatting helpers. Money is stored in minor units (paisa): 550000 = Rs. 5,500.

let currency = "Rs.";
let decimals = 0;

export function configureMoney(symbol: string, dec: string) {
  currency = symbol || "Rs.";
  decimals = dec === "2" ? 2 : 0;
}

export function currencySymbol() {
  return currency;
}

const groupFmt = (d: number) => new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/** 550000 -> "Rs. 5,500" */
export function money(minor: number, withSymbol = true): string {
  const n = (minor ?? 0) / 100;
  const text = groupFmt(decimals).format(Math.abs(n));
  const sign = n < 0 ? "-" : "";
  return withSymbol ? `${sign}${currency} ${text}` : `${sign}${text}`;
}

/** Plain number for inputs and Excel: 550000 -> 5500 */
export function major(minor: number): number {
  return Math.round(minor) / 100;
}

/** "5,500.50" -> 550050. Returns NaN for text that is not a number. */
export function toMinor(input: string | number): number {
  if (typeof input === "number") return Math.round(input * 100);
  const clean = input.replace(/[,\s]/g, "").replace(currency, "").trim();
  if (clean === "") return 0;
  if (!/^-?\d*\.?\d*$/.test(clean)) return NaN;
  return Math.round(parseFloat(clean) * 100);
}

/** Value for an amount input: 550000 -> "5500" */
export function minorToInput(minor: number): string {
  const n = minor / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const pad = (n: number) => String(n).padStart(2, "0");

/** Today in local time as YYYY-MM-DD. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function currentPeriod(): string {
  return today().slice(0, 7);
}

export function addMonths(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function firstOfMonth(period = currentPeriod()): string {
  return `${period}-01`;
}

export function lastOfMonth(period = currentPeriod()): string {
  const [y, m] = period.split("-").map(Number);
  return `${period}-${pad(new Date(y, m, 0).getDate())}`;
}

/** "2026-11" -> "November 2026" */
export function periodLong(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return m ? `${MONTH_NAMES[m - 1]} ${y}` : period;
}

/** "2026-11-13" -> "13 Nov 2026" */
export function fmtDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!m) return iso;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export function fmtDateTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${fmtDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)}, ${time}`;
}

/** "a few seconds ago", "5 minutes ago", "yesterday at 4:10 PM" */
export function timeAgo(ms: number): string {
  if (!ms) return "";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 90) return "a minute ago";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "an hour ago" : `${h} hours ago`;
  return fmtDateTime(ms);
}

export const PAYMENT_METHODS = [
  { value: "cash", label: "Cash" },
  { value: "bank", label: "Bank deposit" },
  { value: "online", label: "Online transfer" },
  { value: "cheque", label: "Cheque" },
  { value: "card", label: "Card" },
  { value: "other", label: "Other" },
];

export function methodLabel(v: string): string {
  return PAYMENT_METHODS.find((m) => m.value === v)?.label ?? v;
}

export const ROLE_LABELS: Record<string, string> = {
  admin: "Administrator",
  accountant: "Accountant",
  viewer: "View only",
};

export const STATUS_LABELS: Record<string, string> = {
  active: "Studying",
  left: "Left school",
  graduated: "Passed out",
};

/** WhatsApp link for a Pakistani mobile number such as 0300-1234567. */
export function whatsappLink(phone: string, text: string, countryCode = "92"): string | null {
  let digits = (phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0") && countryCode) digits = countryCode + digits.slice(1);
  if (digits.length < 10) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function fillTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}

export function fileStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}
