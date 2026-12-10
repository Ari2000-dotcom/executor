import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Funnel, RotateCcw, X } from "lucide-react";

/** One "Filter" button. Everything that narrows a table lives in the panel under it; what is switched on
 *  shows beside the button, so a short list is never a mystery. */
export default function FilterButton({ active, onClear, result, children }: {
  /** the filters now switched on, each with a way to switch it off */
  active: { label: string; off: () => void }[];
  onClear: () => void;
  /** for example "3 of 9 rows" */
  result: ReactNode;
  children: ReactNode;
}) {
  const [at, setAt] = useState<{ right: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!panel.current?.contains(t) && !btn.current?.contains(t)) setAt(null); };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setAt(null);
    const close = () => setAt(null);
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); window.removeEventListener("resize", close); };
  }, [at]);
  const toggle = () => {
    const r = btn.current!.getBoundingClientRect();
    setAt(at ? null : { right: Math.max(8, window.innerWidth - r.right), top: r.bottom + 6 });
  };

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="flex min-w-0 items-center gap-1 overflow-hidden">
        {active.map((a) => (
          <button type="button" key={a.label} className="applied" title={`Remove the filter: ${a.label}`} onClick={a.off}>{a.label}<X size={11} aria-hidden /></button>
        ))}
      </div>
      <button ref={btn} type="button" className={`filter-btn ${active.length ? "on" : ""}`} aria-expanded={!!at} title="Filter this table" onClick={toggle}>
        <Funnel size={13} aria-hidden fill={active.length ? "currentColor" : "none"} />Filter
        {active.length > 0 && <span className="count">{active.length}</span>}
      </button>
      {at && createPortal(
        <div ref={panel} role="dialog" aria-label="Filters" className="pop panel fixed z-50 flex max-h-[70vh] w-[320px] flex-col !border-line-strong text-[13px] text-text shadow-pop" style={{ right: at.right, top: at.top }}>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{children}</div>
          <footer className="flex items-center gap-2 border-t border-line-strong px-3 py-2">
            <span className="num text-[12px] text-muted">{result}</span>
            <button type="button" className="btn-ghost btn-sm ml-auto" disabled={!active.length} onClick={onClear}><RotateCcw size={12} aria-hidden />Clear all</button>
            <button type="button" className="btn-primary btn-sm" onClick={() => setAt(null)}>Done</button>
          </footer>
        </div>, document.body)}
    </div>
  );
}

/** One labelled line inside the filter panel. */
export function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2">
      <span className="text-[12px] text-muted">{label}</span>
      {children}
    </div>
  );
}

/** Up to two choices; pressing the chosen one again shows everything. */
export function Choice({ value, onChange, choices }: { value: string; onChange: (v: string) => void; choices: { id: string; label: ReactNode; tone?: string }[] }) {
  return (
    <div className="fseg wide" role="group">
      {choices.map((c) => <button type="button" key={c.id} data-tone={c.tone} aria-pressed={value === c.id} onClick={() => onChange(value === c.id ? "" : c.id)}>{c.label}</button>)}
    </div>
  );
}

export function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} className="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none focus:border-focus">
      <option value="">All</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}
