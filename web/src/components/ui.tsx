import { useEffect, type ReactNode } from "react";
import type { ApiError } from "../api";
import { X } from "lucide-react";

export function PageHeader({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="panel mb-1.5 flex flex-wrap items-center justify-between gap-4 px-3 py-2.5">
      <div className="min-w-0">
        <h1 className="text-[17px] text-bright">{title}</h1>
        {sub && <div className="mt-1 max-w-[76ch] text-[12px] text-muted">{sub}</div>}
      </div>
      {right}
    </div>
  );
}

export function Stat({ label, value, tone, sub, featured }: { label: string; value: ReactNode; tone?: "up" | "down"; sub?: ReactNode; featured?: boolean }) {
  return (
    <div className={`panel px-3 py-2.5 ${featured ? "!border-line-hover" : ""}`}>
      <div className="sect">{label}</div>
      <div className={`num mt-1 whitespace-nowrap text-[20px] font-medium ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-bright"}`}>{value}</div>
      {sub && <div className="num text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-3 py-2.5 text-[12.5px] text-muted">{children}</div>;
}

export type Tone = "buy" | "sell";

/** Joined cells, one chosen. `tone` washes the chosen cell blue (buy) or coral (sell). */
export function Seg<T extends string | number>({ items, value, onChange }: {
  items: { id: T; label: string; tone?: Tone; hint?: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div className="seg wide" role="tablist">
      {items.map((it) => (
        <button type="button" key={String(it.id)} role="tab" aria-selected={it.id === value} data-tone={it.tone} title={it.hint} onClick={() => onChange(it.id)}>{it.label}</button>
      ))}
    </div>
  );
}

/** The same switch, sized to its labels. */
export function SegInline<T extends string>({ items, value, onChange }: { items: { id: T; label: string; hint?: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="tablist">
      {items.map((it) => (
        <button type="button" key={it.id} role="tab" aria-selected={it.id === value} title={it.hint} onClick={() => onChange(it.id)}>{it.label}</button>
      ))}
    </div>
  );
}

export function Chip({ on, tone, children, onClick }: { on?: boolean; tone?: Tone; children: ReactNode; onClick?: () => void }) {
  const lit = tone === "buy" ? "border-buy-edge bg-buy-soft text-buy" : tone === "sell" ? "border-sell-edge bg-sell-soft text-sell" : "border-line-hover bg-active text-bright";
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`h-[26px] rounded-md border px-2 text-[12px] font-medium transition-colors ${on ? lit : "border-line-strong text-muted hover:bg-hover hover:text-text"}`}>
      {children}
    </button>
  );
}

export function Badge({ tone, children }: { tone: "up" | "down" | "accent" | "muted" | "warn" | Tone; children: ReactNode }) {
  const c = { up: "bg-up-soft text-up", down: "bg-down-soft text-down", accent: "bg-active text-bright", muted: "bg-raised text-ink2", warn: "bg-warn text-warn-ink", buy: "bg-buy-soft text-buy", sell: "bg-sell-soft text-sell" }[tone];
  return <span className={`inline-block rounded-sm px-1.5 py-[3px] text-[11px] font-medium leading-none ${c}`}>{children}</span>;
}

/** Buy or Sell as a small raised key in the colour of the leg. */
export function SideTag({ side }: { side: string }) {
  const buy = side === "BUY";
  return <span title={buy ? "Buy leg" : "Sell leg"} className={`side-key ${buy ? "buy" : "sell"}`}>{buy ? "Buy" : "Sell"}</span>;
}

/** An entry box for numbers: typed by hand, or stepped with the buttons and the arrow keys. The mouse wheel never changes it.
 *  `seed` is where stepping starts when the box is empty (the last price, for price boxes). */
export function NumBox({ value, onChange, step, min = 0, seed, unit, placeholder, autoFocus, label }: {
  value: string; onChange: (v: string) => void; step: number; min?: number; seed?: number; unit?: string;
  placeholder?: string; autoFocus?: boolean; label?: string;
}) {
  const bump = (dir: 1 | -1) => {
    const raw = value.replace(/,/g, "").trim();
    const now = Number(raw);
    // keep whatever precision was typed: 12.5 stepped by 1 is 13.5, not 14
    const places = Math.max(String(step).split(".")[1]?.length ?? 0, raw.split(".")[1]?.length ?? 0);
    if (raw === "") {
      const start = seed && seed > 0 ? Math.round(seed / step) * step : dir > 0 ? Math.max(min, step) : 0;
      if (start > 0) onChange(start.toFixed(places));
      return;
    }
    if (Number.isFinite(now)) onChange(Math.max(min, now + dir * step).toFixed(places));
  };
  return (
    <div className="numbox">
      {/* the input comes first in the markup, so a <label> around this box points at it and not at a button */}
      <input value={value} inputMode="decimal" autoComplete="off" placeholder={placeholder} autoFocus={autoFocus} aria-label={label}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); bump(e.key === "ArrowUp" ? 1 : -1); } }} />
      {unit && <span className="unit">{unit}</span>}
      <button type="button" className="dec" tabIndex={-1} aria-label="Decrease" onClick={(e) => { e.preventDefault(); bump(-1); }}>−</button>
      <button type="button" className="inc" tabIndex={-1} aria-label="Increase" onClick={(e) => { e.preventDefault(); bump(1); }}>+</button>
    </div>
  );
}

export function Modal({ title, onClose, children, width = 440, tone }: { title: string; onClose: () => void; children: ReactNode; width?: number; tone?: Tone }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  const head = tone ? `tone-${tone}` : "";
  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label={title} className="pop panel relative mx-auto mb-6 mt-[9vh] overflow-hidden !border-line-strong shadow-pop" style={{ width, maxWidth: "94vw" }}>
        <div className={`panel-head ${head}`}>
          <h2 className="min-w-0 flex-1 truncate text-[13px] text-bright">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="icon-btn !h-[24px] !w-[24px] !bg-transparent hover:!bg-hover"><X size={14} aria-hidden /></button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

/** An error in plain words: what happened, what to do, and Angel One's own words last. */
export function ErrorBox({ error }: { error: ApiError | string | null }) {
  if (!error) return null;
  const e = typeof error === "string" ? { title: "", message: error, hint: "", broker: "" } : error;
  return (
    <div role="alert" className="rounded-md border border-down/40 bg-down-soft px-3 py-2 text-[13px] text-text">
      {e.title && <div className="font-medium text-down">{e.title}</div>}
      <div>{e.message}</div>
      {e.hint && <div className="mt-0.5 text-xs text-ink2">{e.hint}</div>}
      {e.broker && <div className="mt-0.5 text-[11px] text-muted">Angel One said: {e.broker}</div>}
    </div>
  );
}
