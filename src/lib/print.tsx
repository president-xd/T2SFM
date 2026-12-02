import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";
import { Button, Modal } from "../components/ui";

export type PaperSize = "a4" | "a4-landscape" | "thermal";

const PAGE_CSS: Record<PaperSize, string> = {
  a4: "@page { size: A4 portrait; margin: 9mm; }",
  "a4-landscape": "@page { size: A4 landscape; margin: 7mm; }",
  thermal: "@page { size: 80mm 297mm; margin: 2mm; }",
};

/** Printable width in millimetres for the preview. */
const PAPER_WIDTH: Record<PaperSize, number> = { a4: 192, "a4-landscape": 283, thermal: 76 };

interface PrintJob {
  title: string;
  size: PaperSize;
  content: ReactNode;
}

const Ctx = createContext<{ print: (job: PrintJob) => void } | null>(null);

export function usePrint() {
  const c = useContext(Ctx);
  if (!c) throw new Error("PrintProvider missing");
  return c.print;
}

/**
 * Shows a preview of a document at its real paper size. "Print" opens the Windows print
 * dialog (choose a printer or "Save as PDF").
 */
export function PrintProvider({ children }: { children: ReactNode }) {
  const [job, setJob] = useState<PrintJob | null>(null);
  const print = useCallback((j: PrintJob) => setJob(j), []);
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    if (!job || !frame.current) return;
    const mmToPx = 96 / 25.4;
    const paper = PAPER_WIDTH[job.size] * mmToPx + 40;
    setScale(Math.min(1, frame.current.clientWidth / paper));
  }, [job]);

  const printRoot = document.getElementById("print-root");
  return (
    <Ctx.Provider value={{ print }}>
      {children}
      {job && printRoot && createPortal(
        <>
          <style>{PAGE_CSS[job.size]}</style>
          <div className="doc" style={{ width: `${PAPER_WIDTH[job.size]}mm` }}>
            {job.content}
          </div>
        </>,
        printRoot,
      )}
      <Modal
        open={!!job}
        onClose={() => setJob(null)}
        title={job?.title ?? ""}
        subtitle="This is how it will look on paper."
        size="full"
        footer={
          <>
            <Button variant="ghost" onClick={() => setJob(null)}>
              Close
            </Button>
            <Button variant="primary" icon={Printer} onClick={() => window.print()} autoFocus>
              Print
            </Button>
          </>
        }
      >
        <div ref={frame} className="flex justify-center rounded-xl bg-ink-100 p-5">
          {job && (
            <div style={{ zoom: scale }}>
              <div className="doc bg-white p-[6mm] shadow-pop" style={{ width: `${PAPER_WIDTH[job.size] + 12}mm` }}>
                {job.content}
              </div>
            </div>
          )}
        </div>
      </Modal>
    </Ctx.Provider>
  );
}

// ---------------------------------------------------------------- amount in words

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
    n %= 100;
  }
  if (n >= 20) {
    parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ""));
  } else if (n > 0) {
    parts.push(ONES[n]!);
  }
  return parts.join(" ");
}

/** 550000 (minor units) -> "Rupees Five Thousand Five Hundred Only" (lakh / crore system). */
export function amountInWords(minor: number, currency: string): string {
  let n = Math.floor(Math.abs(minor) / 100);
  if (n === 0) return "Zero";
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${below1000(crore)} Crore`);
  if (lakh) parts.push(`${below1000(lakh)} Lakh`);
  if (thousand) parts.push(`${below1000(thousand)} Thousand`);
  if (n) parts.push(below1000(n));
  const word = /rs|pkr|rupee|₨/i.test(currency) ? "Rupees " : "";
  return `${word}${parts.join(" ")} Only`;
}
