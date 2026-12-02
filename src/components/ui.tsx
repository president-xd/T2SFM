// Shared building blocks. Screens should compose these instead of styling from scratch,
// so the whole app looks and behaves the same.
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  Info,
  Loader2,
  Search,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { currencySymbol } from "../lib/format";

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

// ---------------------------------------------------------------- buttons

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "subtle";

const buttonStyles: Record<ButtonVariant, string> = {
  primary: "bg-brand-600 text-white hover:bg-brand-700 active:bg-brand-800 shadow-sm disabled:bg-brand-300",
  secondary: "bg-white text-ink-700 border border-ink-200 hover:bg-ink-50 hover:border-ink-300 shadow-sm disabled:text-ink-400",
  ghost: "text-ink-600 hover:bg-ink-100 hover:text-ink-800 disabled:text-ink-300",
  danger: "bg-white text-brand-700 border border-brand-200 hover:bg-brand-50 disabled:opacity-50",
  subtle: "bg-brand-50 text-brand-700 hover:bg-brand-100 disabled:opacity-50",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon: Icon, iconRight: IconRight, loading, className, children, disabled, type = "button", ...rest },
  ref,
) {
  const sizes = { sm: "h-8 px-3 text-[13px] gap-1.5", md: "h-9 px-4 text-sm gap-2", lg: "h-11 px-5 text-[15px] gap-2" };
  const iconSize = size === "sm" ? 15 : 17;
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed",
        sizes[size],
        buttonStyles[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 size={iconSize} className="animate-spin" /> : Icon ? <Icon size={iconSize} strokeWidth={2} /> : null}
      {children}
      {IconRight && !loading ? <IconRight size={iconSize} /> : null}
    </button>
  );
});

export function IconButton({
  icon: Icon,
  label,
  onClick,
  tone = "default",
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  onClick?: () => void;
  tone?: "default" | "danger";
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors disabled:opacity-40",
        tone === "danger" ? "text-ink-400 hover:bg-brand-50 hover:text-brand-700" : "text-ink-500 hover:bg-ink-100 hover:text-ink-800",
      )}
    >
      <Icon size={16} />
    </button>
  );
}

// ---------------------------------------------------------------- form controls

const controlBase =
  "w-full rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-800 placeholder:text-ink-400 shadow-[0_1px_0_rgba(0,0,0,0.02)] transition-colors focus:border-brand-400 focus:outline-none focus:ring-3 focus:ring-brand-100 disabled:bg-ink-50 disabled:text-ink-500";

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("block", className)}>
      {label && (
        <span className="mb-1.5 block text-[13px] font-medium text-ink-700">
          {label}
          {required && <span className="ml-0.5 text-brand-600">*</span>}
        </span>
      )}
      {children}
      {error ? (
        <span className="mt-1 block text-xs text-brand-700">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-ink-500">{hint}</span>
      ) : null}
    </label>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cn(controlBase, "h-9", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { className, rows = 3, ...rest },
  ref,
) {
  return <textarea ref={ref} rows={rows} className={cn(controlBase, "py-2 leading-relaxed", className)} {...rest} />;
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={cn(controlBase, "h-9 cursor-pointer appearance-none pr-9", className)} {...rest}>
        {children}
      </select>
      <ChevronDown size={16} className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-400" />
    </div>
  );
}

/** Amount box with the currency symbol in front. `value` is the text the user typed. */
export function MoneyInput({
  value,
  onChange,
  className,
  autoFocus,
  placeholder = "0",
  disabled,
  large,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  autoFocus?: boolean;
  placeholder?: string;
  disabled?: boolean;
  large?: boolean;
  /** Name read out by screen readers when there is no visible label next to the box. */
  label?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <span className={cn("pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400", large ? "text-base" : "text-sm")}>
        {currencySymbol()}
      </span>
      <input
        aria-label={label}
        inputMode="decimal"
        autoFocus={autoFocus}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ""))}
        className={cn(controlBase, "num text-right", large ? "h-12 pl-12 text-xl font-semibold" : "h-9 pl-10")}
      />
    </div>
  );
}

export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn("inline-flex cursor-pointer items-center gap-2 text-sm text-ink-700", disabled && "cursor-not-allowed opacity-60")}>
      <input
        type="checkbox"
        disabled={disabled}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 cursor-pointer rounded border-ink-300 accent-brand-600"
      />
      {label}
    </label>
  );
}

export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex w-full items-start gap-3 text-left">
      <span className={cn("mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors", checked ? "bg-brand-600" : "bg-ink-300")}>
        <span className={cn("h-4 w-4 rounded-full bg-white shadow transition-transform", checked && "translate-x-4")} />
      </span>
      <span>
        <span className="block text-sm font-medium text-ink-800">{label}</span>
        {hint && <span className="block text-xs text-ink-500">{hint}</span>}
      </span>
    </button>
  );
}

export function SearchBox({
  value,
  onChange,
  placeholder = "Search",
  className,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400" />
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(controlBase, "h-9 pr-8 pl-9")}
      />
      {value && (
        <button type="button" onClick={() => onChange("")} className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-700">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- layout pieces

export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {back}
        <h1 className="text-[22px] leading-tight font-semibold tracking-tight text-ink-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-ink-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  className,
  padded = true,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={cn("rounded-xl border border-ink-200 bg-white shadow-card", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-ink-100 px-5 py-3.5">
          <div>
            {title && <h2 className="text-[15px] font-semibold text-ink-900">{title}</h2>}
            {subtitle && <p className="text-xs text-ink-500">{subtitle}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={padded ? "p-5" : ""}>{children}</div>
    </section>
  );
}

/** Row of filters above a table. */
export function Toolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mb-4 flex flex-wrap items-end gap-3", className)}>{children}</div>;
}

type Tone = "gray" | "green" | "amber" | "red" | "blue" | "brand";
const toneStyles: Record<Tone, string> = {
  gray: "bg-ink-100 text-ink-600",
  green: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  amber: "bg-amber-50 text-amber-800 ring-amber-600/20",
  red: "bg-brand-50 text-brand-700 ring-brand-600/15",
  blue: "bg-sky-50 text-sky-700 ring-sky-600/15",
  brand: "bg-brand-600 text-white",
};

export function Badge({ tone = "gray", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-transparent ring-inset", toneStyles[tone], className)}>
      {children}
    </span>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "gray",
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: "gray" | "brand" | "green" | "amber";
  onClick?: () => void;
}) {
  const iconTone = { gray: "bg-ink-100 text-ink-600", brand: "bg-brand-50 text-brand-600", green: "bg-emerald-50 text-emerald-600", amber: "bg-amber-50 text-amber-600" }[tone];
  return (
    <div
      onClick={onClick}
      className={cn(
        "rounded-xl border border-ink-200 bg-white p-4 shadow-card",
        onClick && "cursor-pointer transition-shadow hover:shadow-pop",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13px] font-medium text-ink-500">{label}</p>
        {Icon && (
          <span className={cn("inline-flex h-8 w-8 items-center justify-center rounded-lg", iconTone)}>
            <Icon size={16} />
          </span>
        )}
      </div>
      <p className="num mt-1 text-[22px] font-semibold tracking-tight text-ink-900">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

export function Tabs<T extends string>({ items, value, onChange }: { items: { id: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-5 flex gap-1 border-b border-ink-200">
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          className={cn(
            "-mb-px inline-flex items-center gap-2 border-b-2 px-3 pb-2.5 text-sm font-medium transition-colors",
            value === t.id ? "border-brand-600 text-brand-700" : "border-transparent text-ink-500 hover:text-ink-800",
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="rounded-full bg-ink-100 px-1.5 text-xs text-ink-600">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function KeyValue({ items, columns = 2 }: { items: [string, ReactNode][]; columns?: 1 | 2 | 3 }) {
  const cols = { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3" }[columns];
  return (
    <dl className={cn("grid gap-x-6 gap-y-3", cols)}>
      {items.map(([k, v]) => (
        <div key={k}>
          <dt className="text-xs text-ink-500">{k}</dt>
          <dd className="selectable mt-0.5 text-sm text-ink-800">{v || <span className="text-ink-300">Not added</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function EmptyState({ icon: Icon, title, text, action }: { icon?: LucideIcon; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      {Icon && (
        <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full bg-ink-100 text-ink-400">
          <Icon size={22} />
        </span>
      )}
      <p className="text-[15px] font-medium text-ink-800">{title}</p>
      {text && <p className="mt-1 max-w-md text-sm text-ink-500">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("animate-spin text-brand-600", className)} size={22} />;
}

export function LoadingBlock({ text = "Loading" }: { text?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-sm text-ink-500">
      <Spinner />
      {text}
    </div>
  );
}

export function Notice({ tone = "info", title, children, action }: { tone?: "info" | "warning" | "error" | "success"; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const map = {
    info: ["border-sky-200 bg-sky-50 text-sky-900", Info, "text-sky-600"],
    warning: ["border-amber-200 bg-amber-50 text-amber-900", AlertTriangle, "text-amber-600"],
    error: ["border-brand-200 bg-brand-50 text-brand-900", XCircle, "text-brand-600"],
    success: ["border-emerald-200 bg-emerald-50 text-emerald-900", CheckCircle2, "text-emerald-600"],
  } as const;
  const [cls, Icon, iconCls] = map[tone];
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border px-4 py-3 text-sm", cls)}>
      <Icon size={18} className={cn("mt-0.5 shrink-0", iconCls)} />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={cn(!!title && "mt-0.5", "opacity-90")}>{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
  return (
    <span
      style={{ width: size, height: size, fontSize: size * 0.38 }}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-brand-50 font-semibold text-brand-700"
    >
      {letters || "?"}
    </span>
  );
}

// ---------------------------------------------------------------- table

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: "left" | "right" | "center";
  width?: string;
  /** Enables click-to-sort on this column. */
  sortValue?: (row: T) => string | number;
  className?: string;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  empty,
  footer,
  loading,
  selected,
  onSelectedChange,
  maxHeight,
  rowClassName,
  pageSize = 200,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  footer?: ReactNode;
  loading?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (s: Set<string>) => void;
  maxHeight?: string;
  rowClassName?: (row: T) => string | undefined;
  /** Rows drawn at first; "Show more" adds the next batch (keeps very long lists fast). */
  pageSize?: number;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const get = col.sortValue;
    return [...rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, sort, columns]);

  const selectable = !!selected && !!onSelectedChange;
  const allSelected = selectable && rows.length > 0 && rows.every((r) => selected!.has(rowKey(r)));
  const align = (a?: string) => (a === "right" ? "text-right" : a === "center" ? "text-center" : "text-left");

  return (
    <div className="overflow-auto" style={maxHeight ? { maxHeight } : undefined}>
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead className="sticky top-0 z-10">
          <tr>
            {selectable && (
              <th className="w-10 border-b border-ink-200 bg-ink-50 px-3 py-2.5">
                <input
                  type="checkbox"
                  aria-label="Select all rows"
                  className="h-4 w-4 cursor-pointer accent-brand-600"
                  checked={allSelected}
                  onChange={(e) => onSelectedChange!(new Set(e.target.checked ? rows.map(rowKey) : []))}
                />
              </th>
            )}
            {columns.map((c) => (
              <th
                key={c.key}
                style={c.width ? { width: c.width } : undefined}
                onClick={() => c.sortValue && setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))}
                className={cn(
                  "border-b border-ink-200 bg-ink-50 px-3 py-2.5 text-xs font-medium whitespace-nowrap text-ink-500",
                  align(c.align),
                  c.sortValue && "cursor-pointer hover:text-ink-800",
                )}
              >
                <span className="inline-flex items-center gap-1">
                  {c.header}
                  {sort?.key === c.key && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)}>
                <LoadingBlock />
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)}>{empty ?? <EmptyState title="Nothing to show" />}</td>
            </tr>
          ) : (
            sorted.slice(0, limit).map((r) => {
              const k = rowKey(r);
              const isSel = selectable && selected!.has(k);
              return (
                <tr
                  key={k}
                  onClick={onRowClick ? () => onRowClick(r) : undefined}
                  className={cn("group", onRowClick && "cursor-pointer", isSel ? "bg-brand-50/60" : "hover:bg-ink-50", rowClassName?.(r))}
                >
                  {selectable && (
                    <td className="border-b border-ink-100 px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select row ${k}`}
                        className="h-4 w-4 cursor-pointer accent-brand-600"
                        checked={isSel}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(k);
                          else next.delete(k);
                          onSelectedChange!(next);
                        }}
                      />
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c.key} className={cn("border-b border-ink-100 px-3 py-2.5 text-ink-700", align(c.align), c.align === "right" && "num", c.className)}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
        {!loading && sorted.length > limit && (
          <tbody>
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)} className="border-b border-ink-100 px-3 py-3 text-center text-sm text-ink-500">
                Showing {limit.toLocaleString()} of {sorted.length.toLocaleString()}.{" "}
                <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setLimit((l) => l + pageSize * 5)}>
                  Show more
                </button>{" "}
                <span className="text-ink-300">|</span>{" "}
                <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setLimit(sorted.length)}>
                  Show all
                </button>
              </td>
            </tr>
          </tbody>
        )}
        {footer && !loading && sorted.length > 0 && (
          <tfoot className="sticky bottom-0">
            <tr className="bg-ink-50 font-semibold text-ink-900">
              {selectable && <td className="border-t border-ink-200" />}
              {footer}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/** A footer cell for DataTable totals. */
export function FootCell({ children, align, colSpan }: { children?: ReactNode; align?: "right" | "left"; colSpan?: number }) {
  return (
    <td colSpan={colSpan} className={cn("num border-t border-ink-200 px-3 py-2.5 text-sm", align === "right" ? "text-right" : "text-left")}>
      {children}
    </td>
  );
}

// ---------------------------------------------------------------- modal

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = "md",
  dismissable = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl" | "full";
  /** false = no close button, Esc or outside click (for choices that must be made). */
  dismissable?: boolean;
}) {
  useEffect(() => {
    if (!open || !dismissable) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, dismissable]);
  if (!open) return null;
  const widths = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-3xl", xl: "max-w-5xl", full: "max-w-[min(1200px,94vw)]" };
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink-900/40 p-6 pt-[6vh] backdrop-blur-[2px]">
      <div className="fixed inset-0" onClick={dismissable ? onClose : undefined} />
      <div className={cn("animate-in relative flex max-h-[88vh] w-full flex-col rounded-2xl bg-white shadow-pop", widths[size])}>
        <header className="flex items-start justify-between gap-4 border-b border-ink-100 px-6 py-4">
          <div>
            <h3 className="text-[17px] font-semibold text-ink-900">{title}</h3>
            {subtitle && <p className="mt-0.5 text-sm text-ink-500">{subtitle}</p>}
          </div>
          {dismissable && <IconButton icon={X} label="Close" onClick={onClose} />}
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-ink-100 bg-ink-50/60 px-6 py-3.5">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- popover menu

export function Menu({
  trigger,
  children,
  align = "right",
  width = 240,
}: {
  trigger: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <div onClick={() => setOpen((o) => !o)}>{trigger(open)}</div>
      {open && (
        <div
          style={{ width }}
          className={cn("animate-in absolute z-40 mt-2 rounded-xl border border-ink-200 bg-white p-1.5 shadow-pop", align === "right" ? "right-0" : "left-0")}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon: Icon, children, onClick, active, tone }: { icon?: LucideIcon; children: ReactNode; onClick?: () => void; active?: boolean; tone?: "danger" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
        active ? "bg-brand-50 text-brand-700" : tone === "danger" ? "text-brand-700 hover:bg-brand-50" : "text-ink-700 hover:bg-ink-50",
      )}
    >
      {Icon && <Icon size={16} className="shrink-0" />}
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

// ---------------------------------------------------------------- toasts

type ToastKind = "success" | "error" | "info";
interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
  action?: { label: string; run: () => void };
}
interface ToastApi {
  success: (text: string, action?: ToastItem["action"]) => void;
  error: (text: string) => void;
  info: (text: string) => void;
}
const ToastCtx = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((kind: ToastKind, text: string, action?: ToastItem["action"]) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, kind, text, action }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4500);
  }, []);
  const api = useMemo<ToastApi>(
    () => ({ success: (t, a) => push("success", t, a), error: (t) => push("error", t), info: (t) => push("info", t) }),
    [push],
  );
  return (
    <ToastCtx.Provider value={api}>
      {children}
      {createPortal(
        <div className="fixed right-5 bottom-5 z-[60] flex w-[360px] flex-col gap-2">
          {items.map((t) => {
            const Icon = t.kind === "success" ? CheckCircle2 : t.kind === "error" ? XCircle : Info;
            const color = t.kind === "success" ? "text-emerald-600" : t.kind === "error" ? "text-brand-600" : "text-sky-600";
            return (
              <div key={t.id} className="animate-in flex items-start gap-3 rounded-xl border border-ink-200 bg-white px-4 py-3 text-sm shadow-pop">
                <Icon size={18} className={cn("mt-0.5 shrink-0", color)} />
                <p className="flex-1 text-ink-800">{t.text}</p>
                {t.action && (
                  <button className="text-sm font-medium text-brand-700 hover:underline" onClick={t.action.run}>
                    {t.action.label}
                  </button>
                )}
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </ToastCtx.Provider>
  );
}

export function useToast(): ToastApi {
  const t = useContext(ToastCtx);
  if (!t) throw new Error("ToastProvider missing");
  return t;
}

// ---------------------------------------------------------------- confirm / ask dialogs

interface ConfirmOpts {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
}
interface AskOpts extends ConfirmOpts {
  label: string;
  placeholder?: string;
  initial?: string;
  required?: boolean;
  multiline?: boolean;
}
interface DialogApi {
  confirm: (o: ConfirmOpts) => Promise<boolean>;
  ask: (o: AskOpts) => Promise<string | null>;
}
const DialogCtx = createContext<DialogApi | null>(null);

type Pending =
  | { type: "confirm"; opts: ConfirmOpts; resolve: (v: boolean) => void }
  | { type: "ask"; opts: AskOpts; resolve: (v: string | null) => void };

export function DialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [text, setText] = useState("");
  const api = useMemo<DialogApi>(
    () => ({
      confirm: (opts) => new Promise((resolve) => setPending({ type: "confirm", opts, resolve })),
      ask: (opts) =>
        new Promise((resolve) => {
          setText(opts.initial ?? "");
          setPending({ type: "ask", opts, resolve });
        }),
    }),
    [],
  );
  const close = (value: boolean) => {
    if (!pending) return;
    if (pending.type === "confirm") pending.resolve(value);
    else pending.resolve(value ? text.trim() : null);
    setPending(null);
  };
  const o = pending?.opts;
  const blocked = pending?.type === "ask" && (pending.opts.required ?? true) && !text.trim();
  return (
    <DialogCtx.Provider value={api}>
      {children}
      <Modal
        open={!!pending}
        onClose={() => close(false)}
        title={o?.title ?? ""}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {o?.cancelLabel ?? "Cancel"}
            </Button>
            <Button variant={o?.tone === "danger" ? "danger" : "primary"} disabled={blocked} onClick={() => close(true)} autoFocus={pending?.type === "confirm"}>
              {o?.confirmLabel ?? "Yes, continue"}
            </Button>
          </>
        }
      >
        {o?.message && <div className="text-sm leading-relaxed text-ink-600">{o.message}</div>}
        {pending?.type === "ask" && (
          <Field label={pending.opts.label} className="mt-4">
            {pending.opts.multiline ? (
              <Textarea autoFocus value={text} placeholder={pending.opts.placeholder} onChange={(e) => setText(e.target.value)} />
            ) : (
              <Input
                autoFocus
                value={text}
                placeholder={pending.opts.placeholder}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !blocked && close(true)}
              />
            )}
          </Field>
        )}
      </Modal>
    </DialogCtx.Provider>
  );
}

export function useDialogs(): DialogApi {
  const d = useContext(DialogCtx);
  if (!d) throw new Error("DialogProvider missing");
  return d;
}
