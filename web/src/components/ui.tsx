import { For, Show, type JSX } from "solid-js";
import type { ApiError } from "../api";
import X from "lucide-solid/icons/x";
import { useEscape } from "../overlay";
import { focusMe, typed } from "../ext";

export function PageHeader(props: { title: string; sub?: JSX.Element; right?: JSX.Element }) {
  return (
    <div class="panel mb-1.5 flex flex-wrap items-center justify-between gap-4 px-3 py-2.5">
      <div class="min-w-0">
        <h1 class="text-[17px] text-bright">{props.title}</h1>
        {props.sub && <div class="mt-1 max-w-[76ch] text-[12px] text-muted">{props.sub}</div>}
      </div>
      {props.right}
    </div>
  );
}

export function Stat(props: { label: string; value: JSX.Element; tone?: "up" | "down"; sub?: JSX.Element; featured?: boolean }) {
  return (
    <div class={`panel px-3 py-2.5 ${props.featured ? "!border-line-hover" : ""}`}>
      <div class="sect">{props.label}</div>
      <div class={`num mt-1 whitespace-nowrap text-[20px] font-medium ${props.tone === "up" ? "text-up" : props.tone === "down" ? "text-down" : "text-bright"}`}>{props.value}</div>
      {props.sub && <div class="num text-xs text-muted">{props.sub}</div>}
    </div>
  );
}

export function Empty(props: { children: JSX.Element }) {
  return <div class="px-3 py-2.5 text-[12.5px] text-muted">{props.children}</div>;
}

export type Tone = "buy" | "sell";

type SegItem<T> = { id: T; label: string; tone?: Tone; hint?: string };

// items are matched by place, so a list written out afresh does not rebuild the buttons under the pointer
function Cells<T extends string | number>(props: { items: SegItem<T>[]; value: T; onChange: (v: T) => void }) {
  return (
    <For each={props.items.map((_, i) => i)}>
      {(i) => {
        const it = () => props.items[i];
        return <button type="button" role="tab" aria-selected={it().id === props.value} data-tone={it().tone} title={it().hint} onClick={() => props.onChange(it().id)}>{it().label}</button>;
      }}
    </For>
  );
}

/** Joined cells, one chosen. `tone` washes the chosen cell blue (buy) or coral (sell). */
export function Seg<T extends string | number>(props: { items: SegItem<T>[]; value: T; onChange: (v: T) => void }) {
  return <div class="seg wide" role="tablist"><Cells items={props.items} value={props.value} onChange={props.onChange} /></div>;
}

/** The same switch, sized to its labels. */
export function SegInline<T extends string>(props: { items: SegItem<T>[]; value: T; onChange: (v: T) => void }) {
  return <div class="seg" role="tablist"><Cells items={props.items} value={props.value} onChange={props.onChange} /></div>;
}

export function Chip(props: { on?: boolean; tone?: Tone; children: JSX.Element; onClick?: () => void }) {
  const lit = () => (props.tone === "buy" ? "border-buy-edge bg-buy-soft text-buy" : props.tone === "sell" ? "border-sell-edge bg-sell-soft text-sell" : "border-line-hover bg-active text-bright");
  return (
    <button type="button" onClick={() => props.onClick?.()} aria-pressed={props.on}
      class={`h-[26px] rounded-md border px-2 text-[12px] font-medium transition-colors ${props.on ? lit() : "border-line-strong text-muted hover:bg-hover hover:text-text"}`}>
      {props.children}
    </button>
  );
}

export function Badge(props: { tone: "up" | "down" | "accent" | "muted" | "warn" | Tone; children: JSX.Element }) {
  const c = () => ({ up: "bg-up-soft text-up", down: "bg-down-soft text-down", accent: "bg-active text-bright", muted: "bg-raised text-ink2", warn: "bg-warn text-warn-ink", buy: "bg-buy-soft text-buy", sell: "bg-sell-soft text-sell" })[props.tone];
  return <span class={`inline-block rounded-sm px-1.5 py-[3px] text-[11px] font-medium leading-none ${c()}`}>{props.children}</span>;
}

/** Buy or Sell as a small raised key in the colour of the leg. */
export function SideTag(props: { side: string }) {
  const buy = () => props.side === "BUY";
  return <span title={buy() ? "Buy leg" : "Sell leg"} class={`side-key ${buy() ? "buy" : "sell"}`}>{buy() ? "Buy" : "Sell"}</span>;
}

/** An entry box for numbers: typed by hand, or stepped with the buttons and the arrow keys. The mouse wheel never changes it.
 *  `seed` is where stepping starts when the box is empty (the last price, for price boxes). */
export function NumBox(props: {
  value: string; onChange: (v: string) => void; step: number; min?: number; seed?: number; unit?: string;
  placeholder?: string; autoFocus?: boolean; label?: string;
}) {
  const bump = (dir: 1 | -1) => {
    const min = props.min ?? 0, step = props.step;
    const raw = props.value.replace(/,/g, "").trim();
    const now = Number(raw);
    // keep whatever precision was typed: 12.5 stepped by 1 is 13.5, not 14
    const places = Math.max(String(step).split(".")[1]?.length ?? 0, raw.split(".")[1]?.length ?? 0);
    if (raw === "") {
      const start = props.seed && props.seed > 0 ? Math.round(props.seed / step) * step : dir > 0 ? Math.max(min, step) : 0;
      if (start > 0) props.onChange(start.toFixed(places));
      return;
    }
    if (Number.isFinite(now)) props.onChange(Math.max(min, now + dir * step).toFixed(places));
  };
  return (
    <div class="numbox">
      {/* the input comes first in the markup, so a <label> around this box points at it and not at a button */}
      <input ref={(el) => { if (props.autoFocus) focusMe(el); }} value={props.value} inputmode="decimal" autocomplete="off" placeholder={props.placeholder} aria-label={props.label}
        onInput={(e) => { props.onChange(e.currentTarget.value); typed(e.currentTarget, props.value); }}
        onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); bump(e.key === "ArrowUp" ? 1 : -1); } }} />
      {props.unit && <span class="unit">{props.unit}</span>}
      <button type="button" class="dec" tabindex={-1} aria-label="Decrease" onClick={(e) => { e.preventDefault(); bump(-1); }}>−</button>
      <button type="button" class="inc" tabindex={-1} aria-label="Increase" onClick={(e) => { e.preventDefault(); bump(1); }}>+</button>
    </div>
  );
}

export function Modal(props: { title: string; onClose: () => void; children: JSX.Element; width?: number; tone?: Tone }) {
  useEscape(() => props.onClose());
  return (
    <div class="fixed inset-0 z-40 overflow-y-auto bg-scrim" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div role="dialog" aria-label={props.title} class="pop panel relative mx-auto mb-6 mt-[9vh] overflow-hidden !border-line-strong shadow-pop" style={{ width: `${props.width ?? 440}px`, "max-width": "94vw" }}>
        <div class={`panel-head ${props.tone ? `tone-${props.tone}` : ""}`}>
          <h2 class="min-w-0 flex-1 truncate text-[13px] text-bright">{props.title}</h2>
          <button onClick={() => props.onClose()} aria-label="Close" class="icon-btn !h-[24px] !w-[24px] !bg-transparent hover:!bg-hover"><X size={14} /></button>
        </div>
        <div class="p-4">{props.children}</div>
      </div>
    </div>
  );
}

/** An error in plain words: what happened, what to do, and Angel One's own words last. */
export function ErrorBox(props: { error: ApiError | string | null }) {
  const e = () => (typeof props.error === "string" ? (props.error ? { title: "", message: props.error, hint: "", broker: "" } : null) : props.error);
  return (
    <Show when={e()}>
      <div role="alert" class="rounded-md border border-down/40 bg-down-soft px-3 py-2 text-[13px] text-text">
        {e()!.title && <div class="font-medium text-down">{e()!.title}</div>}
        <div>{e()!.message}</div>
        {e()!.hint && <div class="mt-0.5 text-xs text-ink2">{e()!.hint}</div>}
        {e()!.broker && <div class="mt-0.5 text-[11px] text-muted">The broker said: {e()!.broker}</div>}
      </div>
    </Show>
  );
}
