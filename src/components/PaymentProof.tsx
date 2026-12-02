// The parent's screenshot (or bank slip PDF) of a bank payment: a drop zone that takes a chosen
// file, a dragged file or a pasted picture (Ctrl+V), and the window to attach one to a receipt.
import { useEffect, useRef, useState, type DragEvent } from "react";
import { FileText, ImagePlus, Paperclip, RefreshCw, Trash2 } from "lucide-react";
import { api, errorText, type PaymentRow, type ProofInput } from "../lib/api";
import { useApp } from "../lib/app";
import { bytesToBase64 } from "../lib/challanPdf";
import { fmtDate, money } from "../lib/format";
import { Button, cn, Modal, Notice, useToast } from "./ui";

const MAX_BYTES = 8 * 1024 * 1024;
const SHRINK_BYTES = 1.5 * 1024 * 1024;
const MAX_SIDE = 1600;
const KEEP_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** A screenshot ready to save with a payment. */
export interface PreparedProof {
  fileName: string;
  mime: string;
  size: number;
  dataBase64: string;
}

export const toProofInput = (p: PreparedProof): ProofInput => ({ fileName: p.fileName, dataBase64: p.dataBase64 });

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function isPdf(file: File) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

function baseName(name: string) {
  return name.replace(/\.[^.]+$/, "") || "screenshot";
}

/**
 * Read a picture or PDF. Big pictures (over 1600 px or 1.5 MB) and picture types the app does not
 * keep are made smaller as JPG; PDFs are kept as they are. Throws a message for the user.
 */
export async function prepareProofFile(file: File): Promise<PreparedProof> {
  if (isPdf(file)) {
    if (file.size > MAX_BYTES) throw new Error(`This PDF is ${sizeText(file.size)}. Please choose a file smaller than 8 MB.`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { fileName: file.name || "bank slip.pdf", mime: "application/pdf", size: bytes.length, dataBase64: bytesToBase64(bytes) };
  }
  if (!file.type.startsWith("image/")) throw new Error("Please choose a picture (JPG or PNG) or a PDF.");

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("This picture could not be opened. Please send it as a JPG or PNG.");
  }
  const tooBig = bmp.width > MAX_SIDE || bmp.height > MAX_SIDE || file.size > SHRINK_BYTES;
  let bytes: Uint8Array;
  let mime = file.type;
  let fileName = file.name || "screenshot.png";
  if (tooBig || !KEEP_TYPES.includes(file.type)) {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) throw new Error("This picture could not be made smaller. Please try another one.");
    bytes = new Uint8Array(await blob.arrayBuffer());
    mime = "image/jpeg";
    fileName = `${baseName(fileName)}.jpg`;
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
  }
  bmp.close();
  if (bytes.length > MAX_BYTES) throw new Error("This picture is too large. Please choose one smaller than 8 MB.");
  return { fileName, mime, size: bytes.length, dataBase64: bytesToBase64(bytes) };
}

function pickFile(list: FileList | null | undefined): File | null {
  const files = Array.from(list ?? []);
  return files.find((f) => f.type.startsWith("image/") || isPdf(f)) ?? files[0] ?? null;
}

/**
 * Drop zone for the parent's screenshot: choose a file, drag one in, or paste a copied picture
 * (for example from WhatsApp) with Ctrl+V. Shows a preview once attached.
 */
export function ProofDropZone({
  value,
  onChange,
  name = "screenshot",
}: {
  value: PreparedProof | null;
  onChange: (p: PreparedProof | null) => void;
  /** Used in the names read out by screen readers, keep it unique on the screen. */
  name?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const take = async (file: File | null) => {
    if (!file) return;
    setErr(null);
    setBusy(true);
    try {
      onChangeRef.current(await prepareProofFile(file));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const takeRef = useRef(take);
  takeRef.current = take;

  // Ctrl+V of a copied picture anywhere while this is on screen.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = pickFile(e.clipboardData?.files);
      if (!file || !(file.type.startsWith("image/") || isPdf(file))) return;
      e.preventDefault();
      void takeRef.current(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void take(pickFile(e.dataTransfer.files));
  };

  const fileInput = (
    <input
      ref={input}
      type="file"
      accept="image/*,application/pdf"
      className="hidden"
      aria-label={`Choose ${name} file`}
      onChange={(e) => {
        void take(pickFile(e.target.files));
        e.target.value = "";
      }}
    />
  );

  if (value) {
    const isImage = value.mime.startsWith("image/");
    return (
      <div>
        {fileInput}
        <div className="flex items-start gap-4 rounded-xl border border-ink-200 bg-white p-3">
          {isImage ? (
            <img src={`data:${value.mime};base64,${value.dataBase64}`} alt={`Attached ${name}`} className="h-28 w-28 shrink-0 rounded-lg border border-ink-100 bg-ink-50 object-contain" />
          ) : (
            <span className="inline-flex h-28 w-28 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-ink-100 bg-ink-50 text-ink-500">
              <FileText size={28} />
              <span className="text-xs">PDF</span>
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-sm font-medium text-ink-900">
              <Paperclip size={16} className="shrink-0 text-emerald-600" />
              <span className="truncate">{value.fileName}</span>
            </p>
            <p className="mt-0.5 text-xs text-ink-500">{sizeText(value.size)}, attached</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" icon={RefreshCw} loading={busy} aria-label={`Change ${name}`} onClick={() => input.current?.click()}>
                Change
              </Button>
              <Button size="sm" variant="ghost" icon={Trash2} disabled={busy} aria-label={`Remove ${name}`} onClick={() => onChange(null)}>
                Remove
              </Button>
            </div>
          </div>
        </div>
        {err && <p className="mt-1.5 text-xs text-brand-700">{err}</p>}
      </div>
    );
  }

  return (
    <div>
      {fileInput}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors",
          over ? "border-brand-400 bg-brand-50/60" : "border-ink-200 bg-ink-50/50",
        )}
      >
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-white text-ink-500 shadow-sm">
          <ImagePlus size={18} />
        </span>
        <p className="mt-2 text-sm font-medium text-ink-800">{busy ? "Getting the picture ready" : "Drop the screenshot here"}</p>
        <p className="mt-0.5 text-xs text-ink-500">or paste a copied picture with Ctrl+V. A picture or a PDF, up to 8 MB.</p>
        <Button size="sm" className="mt-3" icon={ImagePlus} loading={busy} aria-label={`Choose ${name} from this computer`} onClick={() => input.current?.click()}>
          Choose file
        </Button>
      </div>
      {err && <p className="mt-1.5 text-xs text-brand-700">{err}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- attach to an existing receipt

export function AttachProofModal({ payment, onClose }: { payment: PaymentRow | null; onClose: () => void }) {
  if (!payment) return null;
  return <AttachWindow payment={payment} onClose={onClose} />;
}

function AttachWindow({ payment, onClose }: { payment: PaymentRow; onClose: () => void }) {
  const { bumpData } = useApp();
  const toast = useToast();
  const [proof, setProof] = useState<PreparedProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    if (!proof) return setErr("Please attach the screenshot first.");
    setErr(null);
    setBusy(true);
    try {
      await api.attachPaymentProof(payment.id, toProofInput(proof));
      toast.success(`Screenshot attached to receipt ${payment.receiptNo}.`);
      bumpData();
      onClose();
    } catch (e) {
      setErr(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title="Attach screenshot"
      subtitle={`Receipt ${payment.receiptNo}, ${payment.studentName}, ${money(payment.amount)} on ${fmtDate(payment.date)}`}
      size="md"
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={Paperclip} loading={busy} disabled={!proof} onClick={() => void save()}>
            Save screenshot
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-600">Attach the screenshot or bank slip the parent sent for this payment. It is kept with the receipt.</p>
        <ProofDropZone value={proof} onChange={setProof} name="screenshot for this receipt" />
        {err && <Notice tone="error">{err}</Notice>}
      </div>
    </Modal>
  );
}
