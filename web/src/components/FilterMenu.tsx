// The funnel in a column heading and the little panel under it.
import { createEffect, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import Funnel from "lucide-solid/icons/funnel";
import { useEscape, useOutside } from "../overlay";
import { focusMe } from "../ext";

/** a list of ticked values, or a lowest and highest number */
export type Filter = string[] | [string, string];

export default function FilterMenu<T>(props: { head: string; kind: "set" | "range"; word?: (v: string) => string; rows: T[]; value: (r: T) => string | number; current: Filter | undefined; onSet: (v: Filter | undefined) => void }) {
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  let btn!: HTMLButtonElement;
  let menu: HTMLDivElement | undefined;
  const active = () => props.current !== undefined;
  useOutside(() => !!at(), () => [menu, btn], () => setAt(null));
  useEscape(() => setAt(null), () => !!at());
  // keep the menu inside the window
  createEffect(() => {
    if (!at()) return;
    queueMicrotask(() => {
      if (!menu) return;
      const r = menu.getBoundingClientRect();
      if (r.right > window.innerWidth - 8) menu.style.left = `${window.innerWidth - r.width - 8}px`;
    });
  });

  const open = () => { const r = btn.getBoundingClientRect(); setAt(at() ? null : { x: r.left, y: r.bottom + 6 }); };
  const options = () => [...new Set(props.rows.map((r) => String(props.value(r))))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const chosen = () => (props.current as string[] | undefined) ?? options();
  const toggle = (v: string) => {
    const next = chosen().includes(v) ? chosen().filter((x) => x !== v) : [...chosen(), v];
    props.onSet(next.length === options().length ? undefined : next);
  };
  const range = () => (props.current as [string, string] | undefined) ?? ["", ""];
  const setRange = (i: 0 | 1, v: string) => {
    const next: [string, string] = [range()[0], range()[1]];
    next[i] = v;
    props.onSet(next[0] === "" && next[1] === "" ? undefined : next);
  };

  return (
    <>
      <button ref={btn} type="button" class={`th-filter ${active() ? "on" : ""}`} aria-label={`Filter ${props.head}`} title={`Filter by ${props.head.toLowerCase()}`} aria-expanded={!!at()} onClick={open}>
        <Funnel size={11} fill={active() ? "currentColor" : "none"} />
      </button>
      <Show when={at()}>
        <Portal>
          <div ref={menu} class="panel fixed z-50 min-w-[180px] !border-line-strong p-2 text-[13px] text-text shadow-pop" style={{ left: `${at()!.x}px`, top: `${at()!.y}px` }}>
            <Show when={props.kind === "range"} fallback={
              <div class="max-h-[260px] overflow-y-auto">
                <For each={options()}>
                  {(v) => (
                    <label class="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1.5 hover:bg-hover">
                      <input type="checkbox" checked={chosen().includes(v)} onChange={() => toggle(v)} />
                      <span class="whitespace-nowrap">{props.word?.(v) ?? v}</span>
                    </label>
                  )}
                </For>
              </div>
            }>
              <div class="space-y-2">
                <input ref={focusMe} class="input num !h-[30px]" inputmode="decimal" placeholder="At least" aria-label={`${props.head} at least`} value={range()[0]} onInput={(e) => setRange(0, e.currentTarget.value)} />
                <input class="input num !h-[30px]" inputmode="decimal" placeholder="At most" aria-label={`${props.head} at most`} value={range()[1]} onInput={(e) => setRange(1, e.currentTarget.value)} />
              </div>
            </Show>
            <button type="button" class="link mt-2 px-1.5 text-[12px] disabled:opacity-40" disabled={!active()} onClick={() => props.onSet(undefined)}>Clear filter</button>
          </div>
        </Portal>
      </Show>
    </>
  );
}
