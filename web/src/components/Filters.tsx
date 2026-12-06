import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { expiryKey, expiryShort, type Issue } from "../api";
import { Chip } from "./ui";

export type F = { under: string; expiry: string; opt: string; product: string; side: string; q: string };
export const F0: F = { under: "", expiry: "", opt: "", product: "", side: "", q: "" };

export function useFilters() {
  const [f, setF] = useState<F>(F0);
  return [f, (p: Partial<F>) => setF((x) => ({ ...x, ...p })), () => setF(F0)] as const;
}

export type Facts = { under: string; expiry?: string; opt: string; product: string; side?: string; text: string };

export function matches(f: F, x: Facts) {
  return (!f.under || x.under === f.under) && (!f.expiry || x.expiry === f.expiry) && (!f.opt || x.opt === f.opt) &&
    (!f.product || x.product === f.product) && (!f.side || x.side === f.side) && (!f.q || x.text.toLowerCase().includes(f.q.toLowerCase()));
}
export const active = (f: F) => Object.values(f).some(Boolean);

function Sel({ value, onChange, label, options }: { value: string; onChange: (v: string) => void; label: string; options: [string, string][] }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}
      className={`h-8 rounded-[6px] border bg-[#2d2d2d] px-2.5 text-[13px] outline-none focus:border-focus ${value ? "border-accent-press text-bright" : "border-line-input text-muted"}`}>
      <option value="">{label}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

const PRODUCT_LABEL: Record<string, string> = { CARRYFORWARD: "Carry forward", INTRADAY: "Intraday", DELIVERY: "Delivery", MARGIN: "Margin" };

/** Filters built from what is actually in the list: underlying, expiry, CE/PE/FUT/EQ, product, side and a text search. */
export function FilterBar({ rows, f, set, reset, right }: { rows: Facts[]; f: F; set: (p: Partial<F>) => void; reset: () => void; right?: ReactNode }) {
  const unders = useMemo(() => [...new Set(rows.map((r) => r.under))].sort(), [rows]);
  const expiries = useMemo(() => [...new Set(rows.map((r) => r.expiry).filter(Boolean) as string[])].sort((a, b) => expiryKey(a) - expiryKey(b)), [rows]);
  const products = useMemo(() => [...new Set(rows.map((r) => r.product))].sort(), [rows]);
  const opts = useMemo(() => ["CE", "PE", "FUT", "EQ"].filter((o) => rows.some((r) => r.opt === o)), [rows]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search symbol" aria-label="Search symbol"
        className="h-8 w-[170px] rounded-[6px] border border-line-input bg-[#2d2d2d] px-3 text-[13px] outline-none placeholder:text-muted focus:border-focus" />
      <Sel value={f.under} onChange={(v) => set({ under: v })} label="Underlying" options={unders.map((u) => [u, u])} />
      <Sel value={f.expiry} onChange={(v) => set({ expiry: v })} label="Expiry" options={expiries.map((e) => [e, expiryShort(e)])} />
      <Sel value={f.product} onChange={(v) => set({ product: v })} label="Product" options={products.map((p) => [p, PRODUCT_LABEL[p] ?? p])} />
      <div className="flex gap-1">{opts.map((o) => <Chip key={o} on={f.opt === o} onClick={() => set({ opt: f.opt === o ? "" : o })}>{o}</Chip>)}</div>
      <div className="flex gap-1"><Chip on={f.side === "BUY"} onClick={() => set({ side: f.side === "BUY" ? "" : "BUY" })}>Buy</Chip><Chip on={f.side === "SELL"} onClick={() => set({ side: f.side === "SELL" ? "" : "SELL" })}>Sell</Chip></div>
      {active(f) && <button onClick={reset} className="text-xs text-accent hover:underline">Clear filters</button>}
      <div className="flex-1" />
      {right}
    </div>
  );
}

export type GroupBy = "none" | "under" | "expiry";
export function GroupToggle({ value, onChange }: { value: GroupBy; onChange: (g: GroupBy) => void }) {
  return (
    <div className="flex items-center gap-1 text-xs text-muted">Group
      {(["none", "under", "expiry"] as const).map((g) => <Chip key={g} on={value === g} onClick={() => onChange(g)}>{g === "none" ? "None" : g === "under" ? "Underlying" : "Expiry"}</Chip>)}
    </div>
  );
}

export function groupRows<T>(rows: T[], by: GroupBy, key: (r: T) => string): { label: string; rows: T[] }[] {
  if (by === "none") return [{ label: "", rows }];
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r) || "Other"; m.set(k, [...(m.get(k) ?? []), r]); }
  const out = [...m.entries()].map(([label, rs]) => ({ label, rows: rs }));
  return by === "expiry" ? out.sort((a, b) => expiryKey(a.label) - expiryKey(b.label)) : out.sort((a, b) => a.label.localeCompare(b.label));
}

const DOT = { danger: "bg-down", warn: "bg-warn-ink", info: "bg-accent" } as const;
/** What looks wrong with the live book, worst first. Collapsed to the top few. */
export function Checks({ issues, compact }: { issues: Issue[]; compact?: boolean }) {
  const [all, setAll] = useState(false);
  if (!issues.length) return <div className="flex items-center gap-2 rounded-[8px] bg-panel px-3 py-2 text-xs text-muted"><span className="h-2 w-2 rounded-full bg-up" />Checks: stop losses match your positions, nothing looks wrong.</div>;
  const shown = all ? issues : issues.slice(0, compact ? 2 : 4);
  return (
    <div className="rounded-[8px] bg-panel px-3 py-2">
      <div className="mb-1 flex items-center gap-3 text-xs">
        <span className="sect">Checks</span>
        <span className="text-down">{issues.filter((i) => i.level === "danger").length || ""} {issues.some((i) => i.level === "danger") ? "need action" : ""}</span>
        <span className="text-warn-ink">{issues.filter((i) => i.level === "warn").length || ""} {issues.some((i) => i.level === "warn") ? "to review" : ""}</span>
        {issues.length > shown.length && <button className="ml-auto text-accent hover:underline" onClick={() => setAll(true)}>Show all {issues.length}</button>}
        {all && <button className="ml-auto text-accent hover:underline" onClick={() => setAll(false)}>Show less</button>}
      </div>
      <ul className="space-y-1">
        {shown.map((i, n) => (
          <li key={n} className="flex items-start gap-2 text-xs">
            <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${DOT[i.level]}`} />
            <span className="min-w-0"><span className={i.level === "danger" ? "text-down" : "text-bright"}>{i.title}</span>
              <span className="text-muted"> · {i.symbol}</span><span className="block text-muted">{i.detail}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The checker as one button with a dropdown, so it does not push the tables down. */
export function ChecksStrip({ issues }: { issues: Issue[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const danger = issues.filter((i) => i.level === "danger").length, warn = issues.filter((i) => i.level === "warn").length;
  if (!issues.length) return <span className="flex items-center gap-2 text-xs text-muted"><span className="h-2 w-2 rounded-full bg-up" />Stop losses match your positions</span>;
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className={`flex h-8 items-center gap-2.5 rounded-[6px] border px-3 text-[13px] ${danger ? "border-down/50 bg-down/10" : "border-line-input bg-panel"} hover:bg-panel2`}>
        <span className={`h-2 w-2 rounded-full ${danger ? "bg-down" : warn ? "bg-warn-ink" : "bg-accent"}`} />
        {danger > 0 && <span className="text-down">{danger} need action</span>}
        {warn > 0 && <span className="text-warn-ink">{warn} to review</span>}
        <span className="max-w-[320px] truncate text-muted">{issues[0].title}</span><span className="text-muted">▾</span>
      </button>
      {open && (
        <div className="pop absolute left-0 top-full z-30 mt-2 w-[600px] max-w-[92vw] rounded-[10px] border border-line-input bg-panel p-3 shadow-2xl">
          <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
            {issues.map((i, n) => (
              <li key={n} className="flex items-start gap-2 text-[13px]">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[i.level]}`} />
                <span className="min-w-0"><span className={i.level === "danger" ? "text-down" : "text-bright"}>{i.title}</span><span className="text-muted"> · {i.symbol}</span>
                  <span className="block text-xs text-muted">{i.detail}</span></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
