import { useEffect, useRef, useState } from "react";
import { api, type StudentRow } from "../lib/api";
import { useDebounced } from "../lib/app";
import { money } from "../lib/format";
import { Avatar, cn, SearchBox } from "./ui";

/**
 * Search box that finds students of the current campus by name, father's name, admission no.,
 * roll no. or phone, and calls `onPick` with the chosen student.
 */
export function StudentPicker({
  onPick,
  autoFocus,
  placeholder = "Search by name, admission no. or phone",
  includeInactive,
}: {
  onPick: (s: StudentRow) => void;
  autoFocus?: boolean;
  placeholder?: string;
  includeInactive?: boolean;
}) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 200);
  const [rows, setRows] = useState<StudentRow[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dq.trim()) {
      setRows([]);
      return;
    }
    let live = true;
    void api.listStudents({ search: dq, status: includeInactive ? "" : "active" }).then((r) => {
      if (live) {
        setRows(r.slice(0, 12));
        setHi(0);
        setOpen(true);
      }
    });
    return () => {
      live = false;
    };
  }, [dq, includeInactive]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, []);

  const pick = (s: StudentRow) => {
    onPick(s);
    setQ("");
    setRows([]);
    setOpen(false);
  };

  return (
    <div
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (!open || !rows.length) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHi((h) => Math.min(rows.length - 1, h + 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setHi((h) => Math.max(0, h - 1));
        } else if (e.key === "Enter") {
          e.preventDefault();
          pick(rows[hi]!);
        }
      }}
    >
      <SearchBox value={q} onChange={setQ} placeholder={placeholder} autoFocus={autoFocus} />
      {open && dq.trim() && (
        <div className="animate-in absolute z-30 mt-1.5 max-h-[360px] w-full overflow-y-auto rounded-xl border border-ink-200 bg-white p-1.5 shadow-pop">
          {rows.length === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-ink-500">No student found.</p>
          ) : (
            rows.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(s)}
                className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left", i === hi ? "bg-brand-50" : "hover:bg-ink-50")}
              >
                <Avatar name={s.name} size={30} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-900">{s.name}</span>
                  <span className="block truncate text-xs text-ink-500">
                    {[s.fatherName && `Father: ${s.fatherName}`, `Adm. ${s.admissionNo}`, [s.className, s.section].filter(Boolean).join(" ")]
                      .filter(Boolean)
                      .join("  ·  ")}
                  </span>
                </span>
                {s.balance > 0 && <span className="num text-xs font-medium text-brand-700">{money(s.balance)} due</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
