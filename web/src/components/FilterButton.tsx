import { createEffect, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import Funnel from "lucide-solid/icons/funnel";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import X from "lucide-solid/icons/x";
import { useEscape, useOutside } from "../overlay";

/** One "Filter" button. Everything that narrows a table lives in the panel under it; what is switched on
 *  shows beside the button, so a short list is never a mystery. */
export default function FilterButton(props: {
  /** the filters now switched on, each with a way to switch it off */
  active: { label: string; off: () => void }[];
  onClear: () => void;
  /** for example "3 of 9 rows" */
  result: JSX.Element;
  children: JSX.Element;
}) {
  const [at, setAt] = createSignal<{ right: number; top: number } | null>(null);
  let btn!: HTMLButtonElement;
  let panel: HTMLDivElement | undefined;
  useOutside(() => !!at(), () => [panel, btn], () => setAt(null));
  createEffect(() => {
    if (!at()) return;
    const close = () => setAt(null);
    window.addEventListener("resize", close);
    onCleanup(() => window.removeEventListener("resize", close));
  });
  useEscape(() => setAt(null), () => !!at());
  const toggle = () => {
    const r = btn.getBoundingClientRect();
    setAt(at() ? null : { right: Math.max(8, window.innerWidth - r.right), top: r.bottom + 6 });
  };

  return (
    <div class="flex min-w-0 items-center gap-1.5">
      <div class="flex min-w-0 items-center gap-1 overflow-hidden">
        <For each={props.active}>
          {(a) => <button type="button" class="applied" title={`Remove the filter: ${a.label}`} onClick={a.off}>{a.label}<X size={11} /></button>}
        </For>
      </div>
      <button ref={btn} type="button" class={`filter-btn ${props.active.length ? "on" : ""}`} aria-expanded={!!at()} title="Filter this table" onClick={toggle}>
        <Funnel size={13} fill={props.active.length ? "currentColor" : "none"} />Filter
        <Show when={props.active.length}><span class="count">{props.active.length}</span></Show>
      </button>
      <Show when={at()}>
        <Portal>
          <div ref={panel} role="dialog" aria-label="Filters" class="pop panel fixed z-50 flex max-h-[70vh] w-[320px] flex-col !border-line-strong text-[13px] text-text shadow-pop" style={{ right: `${at()!.right}px`, top: `${at()!.top}px` }}>
            <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{props.children}</div>
            <footer class="flex items-center gap-2 border-t border-line-strong px-3 py-2">
              <span class="num text-[12px] text-muted">{props.result}</span>
              <button type="button" class="btn-ghost btn-sm ml-auto" disabled={!props.active.length} onClick={() => props.onClear()}><RotateCcw size={12} />Clear all</button>
              <button type="button" class="btn-primary btn-sm" onClick={() => setAt(null)}>Done</button>
            </footer>
          </div>
        </Portal>
      </Show>
    </div>
  );
}

/** One labelled line inside the filter panel. */
export function FilterRow(props: { label: string; children: JSX.Element }) {
  return (
    <div class="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2">
      <span class="text-[12px] text-muted">{props.label}</span>
      {props.children}
    </div>
  );
}

/** Up to two choices; pressing the chosen one again shows everything. */
export function Choice(props: { value: string; onChange: (v: string) => void; choices: { id: string; label: JSX.Element; tone?: string }[] }) {
  return (
    <div class="fseg wide" role="group">
      <For each={props.choices}>{(c) => <button type="button" data-tone={c.tone} aria-pressed={props.value === c.id} onClick={() => props.onChange(props.value === c.id ? "" : c.id)}>{c.label}</button>}</For>
    </div>
  );
}

export function Select(props: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  const words = () => new Map(props.options);
  return (
    <select value={props.value} aria-label={props.label} onChange={(e) => props.onChange(e.currentTarget.value)} class="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none focus:border-focus">
      <option value="">All</option>
      <For each={props.options.map((o) => o[0])}>{(v) => <option value={v} selected={props.value === v}>{words().get(v)}</option>}</For>
    </select>
  );
}
