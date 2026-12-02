import type { ReactNode } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api, errorText } from "./api";
import { useApp } from "./app";
import { fileStamp } from "./format";
import { usePrint } from "./print";
import { useToast } from "../components/ui";
import { ReportDocument, type ReportColumn } from "../components/documents";

/** Excel export and printing for any list or report screen. */
export function useReportTools() {
  const toast = useToast();
  const print = usePrint();
  const { settings, campus, user } = useApp();

  /**
   * Save rows to an .xlsx file chosen by the user. Pass money as plain numbers
   * (use `major(amount)`), not formatted text, so Excel can total them.
   */
  const exportExcel = async (opts: { fileName: string; title: string; subtitle?: string; columns: string[]; rows: (string | number | null)[][] }) => {
    try {
      const path = await save({
        defaultPath: `${opts.fileName} ${campus.name} ${fileStamp()}.xlsx`,
        filters: [{ name: "Excel workbook", extensions: ["xlsx"] }],
      });
      if (!path) return;
      await api.exportXlsx(path, opts.title, opts.subtitle ?? "", opts.columns, opts.rows);
      toast.success("Excel file saved.", { label: "Show file", run: () => void revealItemInDir(path) });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const printReport = (opts: {
    title: string;
    subtitle?: string;
    columns: ReportColumn[];
    rows: ReactNode[][];
    totals?: ReactNode[];
    summary?: [string, ReactNode][];
    landscape?: boolean;
  }) =>
    print({
      title: opts.title,
      size: opts.landscape ? "a4-landscape" : "a4",
      content: (
        <ReportDocument
          title={opts.title}
          subtitle={opts.subtitle}
          columns={opts.columns}
          rows={opts.rows}
          totals={opts.totals}
          summary={opts.summary}
          school={settings.school_name ?? "The Smart School"}
          campus={campus}
          printedBy={user.fullName}
        />
      ),
    });

  return { exportExcel, printReport };
}
