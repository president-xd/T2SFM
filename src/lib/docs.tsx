import { api, errorText } from "./api";
import { useApp } from "./app";
import { usePrint } from "./print";
import { useToast } from "../components/ui";
import { ReceiptDocument, StatementDocument, VoucherDocument } from "../components/documents";

/** Print receipts, fee vouchers and account statements from any screen. */
export function useDocPrinters() {
  const print = usePrint();
  const toast = useToast();
  const { settings, campus } = useApp();
  const school = settings.school_name ?? "The Smart School";

  const printReceipt = async (paymentId: string) => {
    try {
      const doc = await api.receiptDoc(paymentId);
      print({
        title: `Receipt ${doc.payment.receiptNo}`,
        size: settings.receipt_size === "thermal" ? "thermal" : "a4",
        content: <ReceiptDocument doc={doc} school={school} campus={campus} settings={settings} />,
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const printVouchers = async (invoiceIds: string[]) => {
    if (!invoiceIds.length) return toast.info("Please choose at least one voucher.");
    try {
      const docs = await api.voucherDocs(invoiceIds);
      print({
        title: docs.length === 1 ? `Fee voucher ${docs[0]!.invoice.number}` : `${docs.length} fee vouchers`,
        size: "a4-landscape",
        content: <VoucherDocument docs={docs} school={school} campus={campus} settings={settings} />,
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const printStatement = async (studentId: string) => {
    try {
      const [detail, account] = await Promise.all([api.getStudent(studentId), api.studentAccount(studentId)]);
      const s = detail.student;
      print({
        title: `Fee statement for ${s.name}`,
        size: "a4",
        content: (
          <StatementDocument
            account={account}
            studentName={s.name}
            fatherName={s.fatherName}
            admissionNo={s.admissionNo}
            className={[detail.className, s.section].filter(Boolean).join(" ")}
            school={school}
            campus={campus}
          />
        ),
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return { printReceipt, printVouchers, printStatement };
}
