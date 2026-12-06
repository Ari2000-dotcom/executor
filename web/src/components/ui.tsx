import { useEffect, type ReactNode } from "react";
import type { ApiError } from "../api";

export function PageHeader({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 pb-5 pt-8">
      <div className="min-w-0">
        <h1 className="text-[26px] leading-tight text-bright" style={{ fontWeight: 400, letterSpacing: "-0.02em" }}>{title}</h1>
        {sub && <div className="mt-1.5 max-w-[70ch] text-[13px] text-muted">{sub}</div>}
      </div>
      {right}
    </div>
  );
}

export function Stat({ label, value, tone, sub, featured }: { label: string; value: ReactNode; tone?: "up" | "down"; sub?: ReactNode; featured?: boolean }) {
  return (
    <div className={`rounded-[10px] border px-4 py-3 ${featured ? "border-focus/50 bg-sel/60" : "border-transparent bg-panel"}`}>
      <div className="text-xs text-muted">{label}</div>
      <div
        className={`num mt-1 whitespace-nowrap text-[20px] ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : featured ? "text-bright" : "text-text"}`}
        style={{ fontWeight: 400, letterSpacing: "-0.01em" }}
      >{value}</div>
      {sub && <div className="num text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-8 py-16 text-center text-[13px] text-muted">{children}</div>;
}

/** Segmented choice. `tone` tints the chosen item green or red (used for Buy and Sell). */
export function Seg<T extends string | number>({ items, value, onChange, big }: {
  items: { id: T; label: string; tone?: "up" | "down" }[]; value: T; onChange: (v: T) => void; big?: boolean;
}) {
  return (
    <div className={`flex gap-0.5 rounded-[7px] bg-bg p-0.5 ${big ? "h-[38px]" : "h-[32px]"}`} role="tablist">
      {items.map((it) => {
        const on = it.id === value;
        const tint = on ? (it.tone === "up" ? "bg-up/15 text-up" : it.tone === "down" ? "bg-down/15 text-down" : "bg-[#3a3d41] text-bright") : "text-muted hover:bg-panel2 hover:text-text";
        return (
          <button key={String(it.id)} role="tab" aria-selected={on} onClick={() => onChange(it.id)}
            className={`flex-1 rounded-[5px] px-2 text-[13px] transition-colors ${tint}`}>{it.label}</button>
        );
      })}
    </div>
  );
}

/** A segmented switch that sizes to its labels and never wraps. */
export function SegInline<T extends string>({ items, value, onChange }: { items: { id: T; label: string; hint?: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex h-8 shrink-0 gap-0.5 rounded-[7px] bg-bg p-0.5" role="tablist">
      {items.map((it) => (
        <button key={it.id} role="tab" aria-selected={it.id === value} title={it.hint} onClick={() => onChange(it.id)}
          className={`whitespace-nowrap rounded-[5px] px-3 text-[13px] transition-colors ${it.id === value ? "bg-[#3a3d41] text-bright" : "text-muted hover:bg-panel2 hover:text-text"}`}>{it.label}</button>
      ))}
    </div>
  );
}

export function Chip({ on, children, onClick }: { on?: boolean; children: ReactNode; onClick?: () => void }) {
  return (
    <button onClick={onClick}
      className={`h-8 rounded-full border px-3.5 text-[13px] transition-colors ${on ? "border-accent-press bg-accent-press text-white" : "border-line-input text-muted hover:bg-panel2 hover:text-text"}`}>
      {children}
    </button>
  );
}

export function Badge({ tone, children }: { tone: "up" | "down" | "accent" | "muted" | "warn"; children: ReactNode }) {
  const c = { up: "bg-up/12 text-up", down: "bg-down/12 text-down", accent: "bg-accent/12 text-accent", muted: "bg-white/5 text-muted", warn: "bg-warn text-warn-ink" }[tone];
  return <span className={`inline-block rounded-[4px] px-1.5 py-0.5 text-[11px] leading-none ${c}`}>{children}</span>;
}

export function Modal({ title, onClose, children, width = 440 }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pop absolute left-1/2 top-[12%] -translate-x-1/2 rounded-[12px] border border-line-input bg-panel p-5 shadow-2xl" style={{ width, maxWidth: "94vw" }}>
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 text-[15px] text-bright">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-[6px] px-2 py-0.5 text-xs text-muted hover:bg-panel2">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** An error in plain words: what happened, what to do, and Angel One's own words last. */
export function ErrorBox({ error }: { error: ApiError | string | null }) {
  if (!error) return null;
  const e = typeof error === "string" ? { title: "", message: error, hint: "", broker: "" } : error;
  return (
    <div role="alert" className="rounded-[6px] border border-down/40 bg-down/10 px-3 py-2 text-[13px] text-[#f48771]">
      {e.title && <div className="text-down">{e.title}</div>}
      <div>{e.message}</div>
      {e.hint && <div className="mt-0.5 text-xs text-ink2">{e.hint}</div>}
      {e.broker && <div className="mt-0.5 text-[11px] text-muted">Angel One said: {e.broker}</div>}
    </div>
  );
}

export const Th = ({ children, n }: { children?: ReactNode; n?: boolean }) => (
  <th className={`sticky top-0 z-10 bg-bg px-3 py-2 text-[11px] uppercase text-muted ${n ? "text-right" : "text-left"}`} style={{ fontWeight: 500, letterSpacing: "0.04em" }}>{children}</th>
);
