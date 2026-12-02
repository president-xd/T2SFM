// Shows the screenshot or bank slip attached to a payment.
import { useEffect, useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Download } from "lucide-react";
import { api, errorText, type ProofData } from "../lib/api";
import { base64ToBytes } from "../lib/challanPdf";
import { fmtDateTime } from "../lib/format";
import { Button, LoadingBlock, Modal, Notice, useToast } from "./ui";

export function ProofViewer({
  open,
  onClose,
  paymentId,
  receiptNo,
}: {
  open: boolean;
  onClose: () => void;
  paymentId: string;
  /** Shown in the title. */
  receiptNo?: string;
}) {
  if (!open || !paymentId) return null;
  return <ViewerWindow onClose={onClose} paymentId={paymentId} receiptNo={receiptNo} />;
}

function ViewerWindow({ onClose, paymentId, receiptNo }: { onClose: () => void; paymentId: string; receiptNo?: string }) {
  const toast = useToast();
  const [proof, setProof] = useState<ProofData | null>(null);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      .paymentProof(paymentId)
      .then((p) => {
        if (!live) return;
        if (p) setProof(p);
        else setMissing(true);
      })
      .catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
  }, [paymentId]);

  const isPdf = proof?.mime === "application/pdf";
  // PDFs are shown from a temporary link that is removed when the window closes.
  const pdfUrl = useMemo(() => {
    if (!proof || !isPdf) return null;
    return URL.createObjectURL(new Blob([base64ToBytes(proof.dataBase64) as BlobPart], { type: "application/pdf" }));
  }, [proof, isPdf]);
  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  const saveCopy = async () => {
    if (!proof) return;
    try {
      const path = await save({ defaultPath: proof.fileName || `Receipt ${receiptNo ?? ""} bank slip.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
      if (!path) return;
      await api.savePdfFile(path, proof.dataBase64);
      toast.success("A copy of the bank slip was saved.", { label: "Show file", run: () => void revealItemInDir(path) });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={receiptNo ? `Screenshot for receipt ${receiptNo}` : "Payment screenshot"}
      subtitle={proof ? [proof.addedBy && `Added by ${proof.addedBy}`, proof.addedAt && fmtDateTime(proof.addedAt)].filter(Boolean).join(", ") : undefined}
      size="lg"
      footer={
        <>
          {isPdf && (
            <Button icon={Download} onClick={() => void saveCopy()}>
              Save a copy
            </Button>
          )}
          <Button variant="primary" onClick={onClose} autoFocus>
            Close
          </Button>
        </>
      }
    >
      {err ? (
        <Notice tone="error" title="Could not open the screenshot">
          {err}
        </Notice>
      ) : missing ? (
        <Notice tone="info">No screenshot is attached to this payment.</Notice>
      ) : !proof ? (
        <div>
          <LoadingBlock text="Opening the screenshot" />
          <p className="-mt-10 pb-6 text-center text-xs text-ink-500">If it was added on another computer it is fetched from the online records. This can take a moment.</p>
        </div>
      ) : isPdf ? (
        pdfUrl && <iframe title={`Bank slip ${proof.fileName}`} src={pdfUrl} className="h-[65vh] w-full rounded-lg border border-ink-200 bg-ink-50" />
      ) : (
        <div className="flex justify-center rounded-xl bg-ink-50 p-3">
          <img src={`data:${proof.mime};base64,${proof.dataBase64}`} alt={`Screenshot ${proof.fileName}`} className="max-h-[65vh] max-w-full rounded-lg object-contain shadow-sm" />
        </div>
      )}
      {proof && <p className="mt-3 truncate text-xs text-ink-500">{proof.fileName}</p>}
    </Modal>
  );
}
