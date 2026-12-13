import { createMemo, Show } from "solid-js";
import Star from "lucide-solid/icons/star";
import X from "lucide-solid/icons/x";
import type { Instr } from "../api";
import { MOST_WATCHED, isWatched, toggleWatch, useWatchlist } from "../watchlist";
import { useLtp } from "../ticks";
import { Symbol } from "./NoteDetail";
import { Px } from "./Px";
import { Keyed } from "../ext";

function Row(props: { i: Instr; chosen: boolean; onPick: (i: Instr) => void }) {
  const ltp = useLtp(() => props.i.exchange, () => props.i.token);
  return (
    <li class={`flex items-center border-b border-line text-[12px] last:border-0 ${props.chosen ? "bg-raised" : ""}`}>
      <button type="button" class="flex min-w-0 flex-1 items-center gap-3 px-3 py-1 text-left hover:bg-hover" onClick={() => props.onPick(props.i)} title="Load into the ticket">
        <span class="min-w-0 flex-1 truncate"><Symbol code={props.i.symbol} /></span>
        <Show when={ltp()} fallback={<span class="num text-muted" title="Waiting for a price">-</span>}><Px value={ltp()} /></Show>
      </button>
      <button type="button" class="px-2 text-muted hover:text-down" aria-label={`Remove ${props.i.symbol} from the watchlist`} onClick={() => toggleWatch(props.i)}><X size={13} /></button>
    </li>
  );
}

export default function Watchlist(props: { sel: Instr | null; onPick: (i: Instr) => void }) {
  const list = useWatchlist();
  const on = createMemo(() => !!props.sel && isWatched(list(), props.sel));
  return (
    <Show when={props.sel || list().length}>
      <section class="panel overflow-hidden !border-line-strong" aria-label="Watchlist">
        <header class="flex items-center gap-2 border-b border-line bg-raised px-3 py-1">
          <h2 class="text-[12px] font-semibold text-bright">Watchlist</h2>
          <span class="num text-[11px] text-muted">{list().length}</span>
          <span class="flex-1" />
          <Show when={props.sel}>
            <button type="button" class="side-toggle !h-[22px]" aria-pressed={on()} disabled={!on() && list().length >= MOST_WATCHED} onClick={() => toggleWatch(props.sel!)}>
              <Star size={12} fill={on() ? "currentColor" : "none"} class={on() ? "text-warn-ink" : ""} />{on() ? "Watching" : "Watch this"}
            </button>
          </Show>
        </header>
        <Show when={list().length}>
          <ul class="max-h-[200px] overflow-y-auto">
            <Keyed each={list()} by={(i) => i.exchange + i.token}>{(i) => <Row i={i()} chosen={props.sel?.token === i().token && props.sel?.exchange === i().exchange} onPick={props.onPick} />}</Keyed>
          </ul>
        </Show>
      </section>
    </Show>
  );
}
