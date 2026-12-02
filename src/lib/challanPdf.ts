// Fee challans as PDF files: one A4 landscape page with the bank, school and parent copies,
// drawn to look like the printed fee voucher (components/documents.tsx).
// Sizes are in PDF points (1 mm = 2.835 pt); y positions are measured from the top of the page.
import { PDFDocument, StandardFonts, rgb, type Color, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import logoUrl from "../assets/logo.png";
import type { BankAccount, Settings, VoucherDoc } from "./api";
import { fmtDate, money, periodLong } from "./format";

const MM = 72 / 25.4;
const PAGE_W = 841.89;
const PAGE_H = 595.28;
const GAP = 4 * MM;
const COPY_W = (PAGE_W - 2 * 7 * MM - 2 * GAP) / 3;
const COPY_H = 190 * MM;
const LEFT = (PAGE_W - 3 * COPY_W - 2 * GAP) / 2;
const TOP = (PAGE_H - COPY_H) / 2;
const PAD = 3 * MM;
const COPIES = ["Bank copy", "School copy", "Parent copy"];

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const BRAND = hex("#d8182a");
const BORDER = hex("#c9c9cf");
const INK = hex("#111111");
const LABEL = hex("#666666");
const SOFT = hex("#555555");
const DARK = hex("#444444");
const HEAD_BG = hex("#f4f4f6");
const BOX_BG = hex("#f6f6f8");
const SIGN = hex("#888888");
const WHITE = rgb(1, 1, 1);

// ---------------------------------------------------------------- text helpers

/** Look-alike plain characters for common typographic ones, by character code. */
const SWAP = new Map<number, string>([
  [0x2018, "'"],
  [0x2019, "'"],
  [0x201a, "'"],
  [0x2032, "'"],
  [0x201c, '"'],
  [0x201d, '"'],
  [0x201e, '"'],
  [0x2033, '"'],
  [0x2010, "-"],
  [0x2011, "-"],
  [0x2012, "-"],
  [0x2013, "-"],
  [0x2014, "-"],
  [0x2015, "-"],
  [0x2212, "-"],
  [0x2026, "..."],
  [0x00a0, " "],
  [0x2002, " "],
  [0x2003, " "],
  [0x2009, " "],
  [0x202f, " "],
  [0x200b, ""],
  [0x200c, ""],
  [0x200d, ""],
  [0xfeff, ""],
  [0x20a8, "Rs"],
]);

/** The standard PDF fonts only have Western letters; anything else becomes "?". */
export function pdfSafe(text: string | null | undefined): string {
  let out = "";
  for (const ch of text ?? "") {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa1 && c <= 0xff)) out += ch;
    else if (c === 9 || c === 10 || c === 13) out += " ";
    else out += SWAP.get(c) ?? "?";
  }
  return out;
}

/** Shorten text with "..." so it fits in `maxW`. */
function fit(text: string, font: PDFFont, size: number, maxW: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxW) return text;
  let s = text;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}...`, size) > maxW) s = s.slice(0, -1);
  return `${s.trimEnd()}...`;
}

/** Font size (at most `size`) at which the text fits in `maxW`. */
function fitSize(text: string, font: PDFFont, size: number, maxW: number): number {
  const w = font.widthOfTextAtSize(text, size);
  return w <= maxW ? size : Math.max(size * 0.6, (size * maxW) / w);
}

/** Break text into lines no wider than `maxW`. */
function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxW) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    // A single word longer than the line is cut into pieces.
    while (font.widthOfTextAtSize(line, size) > maxW && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > maxW) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines;
}

const roundedPath = (w: number, h: number, r: number) =>
  `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;

// ---------------------------------------------------------------- one copy

interface View {
  school: string;
  campus: string;
  details: [string, string][];
  items: [string, string][];
  thisMonth: string;
  previous: [string, string] | null;
  dueDate: string;
  payable: string;
  late: string | null;
  accounts: BankAccount[];
  bankDetails: string;
  notes: string[];
}

interface Kit {
  /** null while measuring. */
  page: PDFPage | null;
  reg: PDFFont;
  bold: PDFFont;
  serif: PDFFont;
  logo: PDFImage | null;
}

/** Draws (or, without a page, measures) one copy. Returns how far the content runs past the space it has (0 = fits). */
function drawCopy(kit: Kit, v: View, x0: number, copy: string, k: number): number {
  const page = kit.page;
  const { reg, bold, serif } = kit;
  const Y = (t: number) => PAGE_H - t;
  const text = (s: string, x: number, t: number, size: number, font: PDFFont, color: Color = INK) => {
    if (page && s) page.drawText(s, { x, y: Y(t + size * 0.82), size, font, color });
  };
  const right = (s: string, xr: number, t: number, size: number, font: PDFFont, color: Color = INK) =>
    text(s, xr - font.widthOfTextAtSize(s, size), t, size, font, color);
  const pair = (label: string, value: string, x: number, t: number, size: number, maxW: number) => {
    const lw = reg.widthOfTextAtSize(label, size);
    text(label, x, t, size, reg, LABEL);
    text(fit(value, bold, size, maxW - lw), x + lw, t, size, bold, INK);
  };
  const box = (x: number, t: number, w: number, h: number, opts: { fill?: Color; border?: Color; bw?: number; r?: number }) => {
    if (!page) return;
    const o: { x: number; y: number; color?: Color; borderColor?: Color; borderWidth?: number } = { x, y: Y(t) };
    if (opts.fill) o.color = opts.fill;
    if (opts.border) {
      o.borderColor = opts.border;
      o.borderWidth = opts.bw ?? 0.75;
    }
    if (opts.r) page.drawSvgPath(roundedPath(w, h, opts.r), o);
    else page.drawRectangle({ ...o, y: Y(t + h), width: w, height: h });
  };
  const hline = (x1: number, x2: number, t: number, color: Color, thickness: number) => {
    if (page) page.drawLine({ start: { x: x1, y: Y(t) }, end: { x: x2, y: Y(t) }, thickness, color });
  };

  const L = x0 + PAD;
  const R = x0 + COPY_W - PAD;
  const W = R - L;
  box(x0, TOP, COPY_W, COPY_H, { border: BORDER, bw: 0.75, r: 1.5 * MM });
  let y = TOP + PAD;

  // Header: logo, school name and campus.
  const logoH = 11 * MM * k;
  const logoW = kit.logo ? (logoH * kit.logo.width) / kit.logo.height : 0;
  const tx = L + (logoW ? logoW + 2.5 * MM * k : 0);
  const nameSize = fitSize(v.school, serif, 13 * k, R - tx);
  const campusSize = 7.2 * k;
  const blockH = nameSize * 1.05 + 1.2 * k + campusSize;
  const headH = Math.max(logoH, blockH);
  if (page && kit.logo) page.drawImage(kit.logo, { x: L, y: Y(y + (headH + logoH) / 2), width: logoW, height: logoH });
  const bt = y + (headH - blockH) / 2;
  text(v.school, tx, bt, nameSize, serif, BRAND);
  text(fit(v.campus, bold, campusSize, R - tx), tx, bt + nameSize * 1.05 + 1.2 * k, campusSize, bold);
  y += headH + 1.5 * MM * k;
  hline(L, R, y + 0.75, BRAND, 1.5);
  y += 1.5 + 2.5 * MM * k;

  // Title band and copy name.
  const titleSize = 7.5 * k;
  const bandH = titleSize + 2 * MM * k;
  const bandW = bold.widthOfTextAtSize("FEE VOUCHER", titleSize) + 6 * MM * k;
  box(L, y, bandW, bandH, { fill: BRAND, r: 1 * MM });
  text("FEE VOUCHER", L + 3 * MM * k, y + 1 * MM * k, titleSize, bold, WHITE);
  right(copy, R, y + (bandH - 7.1 * k) / 2, 7.1 * k, bold, DARK);
  y += bandH + 2 * MM * k;

  // Where to pay.
  const pSize = 6.8 * k;
  const pLine = pSize * 1.3;
  const padV = 1.2 * MM * k;
  const padH = 2 * MM * k;
  const innerW = W - 2 * padH;
  type PayLine = { label?: string; value: string; strong?: boolean; gap?: number };
  const pay: PayLine[] = [];
  if (v.accounts.length) {
    pay.push({ value: "Pay at", strong: true });
    v.accounts.forEach((a, i) => {
      pay.push({ value: pdfSafe([a.bankName, a.branch].filter(Boolean).join(", ")), strong: true, gap: i === 0 ? 0.6 * k : 2 * k });
      if (a.accountTitle) pay.push({ label: "Account title: ", value: pdfSafe(a.accountTitle) });
      pay.push({ label: "Account no.: ", value: pdfSafe(a.accountNumber) });
      if (a.iban) pay.push({ label: "IBAN: ", value: pdfSafe(a.iban) });
    });
  } else if (v.bankDetails.trim()) {
    for (const raw of v.bankDetails.split(/\r?\n/)) {
      for (const l of wrap(pdfSafe(raw), reg, pSize, innerW)) pay.push({ value: l });
    }
  }
  if (pay.length) {
    const boxH = pay.reduce((t, l) => t + pLine + (l.gap ?? 0), 0) + 2 * padV;
    box(L, y, W, boxH, { fill: BOX_BG, r: 1 * MM });
    let ly = y + padV;
    for (const l of pay) {
      ly += l.gap ?? 0;
      const t = ly + (pLine - pSize) / 2;
      if (l.label) pair(l.label, l.value, L + padH, t, pSize, innerW);
      else text(fit(l.value, l.strong ? bold : reg, pSize, innerW), L + padH, t, pSize, l.strong ? bold : reg);
      ly += pLine;
    }
    y += boxH + 1.5 * MM * k;
  }

  // Voucher details.
  const dSize = 7.5 * k;
  const dLine = dSize * 1.4;
  y += 1.5 * MM * k;
  for (const [label, value] of v.details) {
    pair(`${label}: `, value, L, y + (dLine - dSize) / 2, dSize, W);
    y += dLine;
  }
  y += 1.5 * MM * k;

  // Fee table.
  const fSize = 7.1 * k;
  const rowH = fSize * 1.4 + 6 * k;
  const amountW = 26 * MM;
  const cellPad = 4.5 * k;
  const row = (label: string, amount: string, opts: { head?: boolean; strongAmount?: boolean } = {}) => {
    if (opts.head) box(L, y, W, rowH, { fill: HEAD_BG });
    box(L, y, W - amountW, rowH, { border: BORDER, bw: 0.75 });
    box(R - amountW, y, amountW, rowH, { border: BORDER, bw: 0.75 });
    const t = y + 3 * k + (fSize * 1.4 - fSize) / 2;
    text(fit(label, opts.head ? bold : reg, fSize, W - amountW - 2 * cellPad), L + cellPad, t, fSize, opts.head ? bold : reg);
    right(amount, R - cellPad, t, fSize, opts.head || opts.strongAmount ? bold : reg);
    y += rowH;
  };
  y += 1 * MM * k;
  row("Fee", "Amount", { head: true });
  for (const [d, a] of v.items) row(d, a);
  row("This month", v.thisMonth, { strongAmount: true });
  if (v.previous) row(v.previous[0], v.previous[1]);

  // Amount to pay and the due date.
  y += 2 * MM * k;
  const boxPadV = 1.5 * MM * k;
  const lateSize = 7.1 * k;
  const payLineH = 9 * k * 1.25;
  const payBoxH = 2 * boxPadV + payLineH + (v.late ? lateSize * 1.4 + 0.5 * MM * k : 0);
  box(L, y, W, payBoxH, { border: BRAND, bw: 1.1, r: 1 * MM });
  const pl = L + padH;
  const pr = R - padH;
  const py = y + boxPadV + (payLineH - 7.5 * k) / 2;
  text("Pay by ", pl, py, 7.5 * k, reg);
  text(v.dueDate, pl + reg.widthOfTextAtSize("Pay by ", 7.5 * k), py, 7.5 * k, bold);
  right(v.payable, pr, y + boxPadV + (payLineH - 9 * k) / 2, 9 * k, bold);
  if (v.late) {
    const ly = y + boxPadV + payLineH + 0.5 * MM * k + (lateSize * 1.4 - lateSize) / 2;
    text("After due date", pl, ly, lateSize, reg, DARK);
    right(fit(v.late, bold, lateSize, pr - pl - reg.widthOfTextAtSize("After due date  ", lateSize)), pr, ly, lateSize, bold, DARK);
  }
  y += payBoxH;

  // Notes.
  const nSize = 6.4 * k;
  for (const [i, note] of v.notes.entries()) {
    y += (i === 0 ? 1.5 : 1) * MM * k;
    const font = i === 0 && v.notes.length > 1 ? bold : reg;
    for (const l of wrap(note, font, nSize, W)) {
      text(l, L, y, nSize, font, SOFT);
      y += nSize * 1.35;
    }
  }

  // Signature lines at the bottom.
  const sSize = 6.4 * k;
  const sTop = TOP + COPY_H - PAD - sSize * 1.3 - 1.5;
  const sign = (label: string, alignRight: boolean) => {
    const w = reg.widthOfTextAtSize(label, sSize) + 6 * MM * k;
    const x = alignRight ? R - w : L;
    hline(x, x + w, sTop, SIGN, 0.75);
    text(label, x + 3 * MM * k, sTop + 1.5, sSize, reg, DARK);
  };
  sign("Officer", false);
  sign("Cashier / stamp", true);

  return Math.max(0, y + 5 * MM * k - sTop);
}

function viewOf(doc: VoucherDoc, school: string, settings: Settings): View {
  const inv = doc.invoice;
  const s = doc.student;
  const late =
    doc.lateFeeMode === "fixed" && doc.lateFee > 0
      ? money(doc.payable + doc.lateFee)
      : doc.lateFeeMode === "per_day" && doc.lateFee > 0
        ? `${money(doc.payable)} plus ${money(doc.lateFee)} per day`
        : null;
  const details: [string, string][] = [
    ["Voucher no.", inv.number],
    ["Fee month", periodLong(inv.period)],
    ["Student", s.name],
    ["Father / guardian", s.fatherName],
    ["Admission no.", s.admissionNo],
    ["Class", [inv.className, s.section].filter(Boolean).join(" ")],
    ["Issue date", fmtDate(inv.issueDate)],
  ];
  return {
    school: pdfSafe(school),
    campus: pdfSafe(doc.campus?.name ?? ""),
    details: details.map(([k, v]) => [k, pdfSafe(v) || "-"]),
    items: doc.items.filter((i) => i.amount !== 0).map((i) => [pdfSafe(i.description), pdfSafe(money(i.amount))]),
    thisMonth: pdfSafe(money(inv.total)),
    previous: doc.previousBalance !== 0 ? [doc.previousBalance > 0 ? "Previous dues" : "Less: already paid", pdfSafe(money(doc.previousBalance))] : null,
    dueDate: pdfSafe(fmtDate(inv.dueDate)),
    payable: pdfSafe(money(doc.payable)),
    late: late ? pdfSafe(late) : null,
    accounts: (doc.bankAccounts ?? []).filter((a) => a.active !== false),
    bankDetails: doc.campus?.bankDetails ?? "",
    notes: [inv.note, settings.voucher_note].map((n) => pdfSafe((n ?? "").trim())).filter(Boolean),
  };
}

// ---------------------------------------------------------------- public

/**
 * One fee challan: an A4 landscape page with the bank, school and parent copies.
 * `logo` is the image bytes (JPG or PNG), see `loadChallanLogo`.
 */
export async function buildChallanPdf(doc: VoucherDoc, opts: { school: string; settings: Settings; logo: Uint8Array }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfSafe(`Fee voucher ${doc.invoice.number}, ${doc.student.name}, ${periodLong(doc.invoice.period)}`));
  pdf.setAuthor(pdfSafe(opts.school));
  pdf.setCreator(pdfSafe(opts.school));
  pdf.setProducer(pdfSafe(opts.school));
  const [reg, bold, serif] = await Promise.all([
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
    pdf.embedFont(StandardFonts.TimesRoman),
  ]);
  let logo: PDFImage | null = null;
  if (opts.logo.length > 4) {
    try {
      logo = opts.logo[0] === 0xff && opts.logo[1] === 0xd8 ? await pdf.embedJpg(opts.logo) : await pdf.embedPng(opts.logo);
    } catch {
      logo = null;
    }
  }
  const view = viewOf(doc, opts.school, opts.settings);

  // Measure first; a voucher with many fee lines or bank accounts is drawn a little smaller so it still fits.
  const measure: Kit = { page: null, reg, bold, serif, logo };
  let k = 1;
  for (let i = 0; i < 4; i++) {
    const over = drawCopy(measure, view, LEFT, COPIES[0]!, k);
    if (over <= 0) break;
    k = Math.max(0.55, k * (1 - over / (COPY_H - 2 * PAD)) - 0.02);
  }

  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const kit: Kit = { page, reg, bold, serif, logo };
  COPIES.forEach((copy, i) => drawCopy(kit, view, LEFT + i * (COPY_W + GAP), copy, k));
  return pdf.save();
}

/**
 * The school logo, made small and placed on white, ready for `buildChallanPdf`. Load it once
 * for a whole batch: a small JPG is much quicker to put in thousands of files than the full PNG.
 */
export async function loadChallanLogo(): Promise<Uint8Array> {
  const blob = await (await fetch(logoUrl)).blob();
  try {
    const bmp = await createImageBitmap(blob);
    const h = 200;
    const w = Math.round((bmp.width * h) / bmp.height);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const jpg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (jpg) return new Uint8Array(await jpg.arrayBuffer());
  } catch {
    // Use the original picture below.
  }
  return new Uint8Array(await blob.arrayBuffer());
}

/** File bytes as base64 text, converted in pieces so large files do not run out of memory. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let s = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(s);
}

/** base64 text back to bytes. */
export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
