// After 3:25 PM India time every net position has to be zero. This pops up on every page when one is not.
// It can be tucked into a small tab at the edge, but never dismissed while something is still open.
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { getAccount, setAccount, type SquareOff } from "../api";
import { Keyed } from "../ext";
import { Symbol } from "./NoteDetail";

/** Only used when the server cannot be asked: is it past 3:25 PM in India? */
const pastCutoff = () => {
  const t = new Date(Date.now() + 5.5 * 3600_000);
  return t.getUTCHours() * 60 + t.getUTCMinutes() >= 15 * 60 + 25;
};

const NARROW = "(max-width: 1180px)";

export default function SquareOffAlert(props: { data?: SquareOff; failed: boolean; onShow: () => void }) {
  const open = createMemo(() => (props.data?.due ? props.data.open : []));
  const unchecked = createMemo(() => (props.data?.due ? props.data.unchecked : []));
  const cannotAsk = () => props.failed && pastCutoff();

  const openCount = createMemo(() => open().length);
  createEffect(() => {
    if (!openCount()) return;
    const before = document.title;
    document.title = `⚠ ${openCount()} NOT SQUARED OFF`;
    onCleanup(() => { document.title = before; });
  });

  // The positions table shows one account, so switch to the one that is not flat first.
  const show = (account: string) => {
    props.onShow();
    if (account !== getAccount()) setAccount(account);
  };

  // Hiding covers only what was on screen then: anything new pops the card up again.
  const keys = createMemo(() => [
    ...open().map((p) => `${p.account}|${p.exchange}|${p.symbol}|${p.product}`),
    ...unchecked().map((u) => `unchecked|${u.label}`),
    ...(cannotAsk() ? ["cannot-ask"] : []),
  ]);
  const [hidden, setHidden] = createSignal<string[]>([]);
  // Where the full card would lie over the order ticket and its Buy button, it waits as the tab until asked for.
  const media = matchMedia(NARROW);
  const [narrow, setNarrow] = createSignal(media.matches);
  const sized = () => setNarrow(media.matches);
  media.addEventListener("change", sized);
  onCleanup(() => media.removeEventListener("change", sized));
  const [asked, setAsked] = createSignal(false);
  const tucked = createMemo(() => (narrow() && !asked()) || keys().every((k) => hidden().includes(k)));

  // Forget what has been closed, so that the same position opening again counts as new.
  createEffect(on(() => keys().join(), () => {
    const now = keys();
    setHidden((h) => (h.every((k) => now.includes(k)) ? h : h.filter((k) => now.includes(k))));
  }));

  // the pop-up notifications stack above this card, never on it
  const root = document.documentElement.style;
  const watch = new ResizeObserver(([e]) => root.setProperty("--sq-h", `${(e.target as HTMLElement).offsetHeight + 8}px`));
  const card = (el: HTMLElement) => { watch.disconnect(); watch.observe(el); };
  createEffect(() => { if (!keys().length) { watch.disconnect(); root.removeProperty("--sq-h"); } });
  onCleanup(() => { watch.disconnect(); root.removeProperty("--sq-h"); });

  const title = () => (open().length ? `${open().length} position${open().length > 1 ? "s" : ""} still open` : "Square-off not fully checked");
  const tone = () => (open().length ? "bg-alarm text-alarm-ink" : "bg-warn text-warn-ink");

  return (
    <Show when={keys().length}>
      <Show when={!tucked()} fallback={
        <button ref={card} class={`toast fixed bottom-9 right-0 z-40 flex items-center gap-2 rounded-l-md py-2 pl-2 pr-3 text-xs font-semibold shadow-pop ${tone()}`}
          onClick={() => { setHidden([]); setAsked(true); }} aria-label={`Show warning: ${title()}`}>
          <ChevronLeft size={14} />
          <span class="h-2 w-2 rounded-full bg-current" />
          {open().length ? `${open().length} open` : "Check"}
        </button>
      }>
        <div ref={card} role="alert" class="toast panel fixed bottom-9 right-3 z-40 w-[330px] max-w-[94vw] overflow-hidden shadow-pop">
          <div class={`flex items-center gap-2 py-2 pl-3 pr-1.5 ${tone()}`}>
            <span class="h-2 w-2 shrink-0 rounded-full bg-current" />
            <span class="flex-1 text-[13px] font-semibold">{title()}</span>
            <button class="rounded p-1 hover:bg-scrim" onClick={() => { setHidden(keys()); setAsked(false); }} aria-label="Hide warning" title="Hide to the edge">
              <ChevronRight size={16} />
            </button>
          </div>
          <Show when={open().length > 0}>
            <div class="px-3 pt-2 text-xs text-ink2">It is past 3:25 PM. Net quantity must be zero.</div>
            <ul class="mt-1.5 max-h-[168px] overflow-y-auto">
              <Keyed each={open()} by={(p) => `${p.account}|${p.exchange}|${p.symbol}|${p.product}`}>
                {(p) => (
                  <li>
                    <button class="num flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs hover:bg-hover" onClick={() => show(p().account)}>
                      <span class="min-w-0 flex-1">
                        <span class="block truncate text-text"><Symbol code={p().symbol} plain /></span>
                        <span class="block truncate text-[11px] text-muted">{p().label} · {p().product}</span>
                      </span>
                      <span class={`font-semibold ${p().net > 0 ? "text-up" : "text-down"}`}>{p().net > 0 ? "+" : ""}{p().net}</span>
                    </button>
                  </li>
                )}
              </Keyed>
            </ul>
          </Show>
          <Show when={unchecked().length > 0 || cannotAsk()}>
            <div class="border-t border-line bg-warn px-3 py-2 text-xs text-warn-ink">
              <span style={{ "font-weight": 500 }}>After 3:25 PM, but not everything could be checked. Look in the broker's app.</span>{" "}
              {cannotAsk() ? "Executor is not answering." : unchecked().map((u) => `${u.label}: ${u.reason}`).join("  ")}
            </div>
          </Show>
          <Show when={open().length > 0}>
            <div class="border-t border-line p-2">
              <button class="btn btn-sm w-full justify-center bg-alarm text-alarm-ink" onClick={() => show(open()[0].account)}>Show positions</button>
            </div>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
