import { createSignal, For, Show } from "solid-js";
import BellPlus from "lucide-solid/icons/bell-plus";
import X from "lucide-solid/icons/x";
import { inr, type Instr } from "../api";
import { MOST, addAlert, removeAlert, useAlerts } from "../alerts";
import { useLtp } from "../ticks";
import { Symbol } from "./NoteDetail";
import { typed } from "../ext";

function Last(props: { exchange: string; token: string }) {
  const p = useLtp(() => props.exchange, () => props.token);
  return <span class="num text-muted" title="Last price">{p() ? inr(p()!) : "-"}</span>;
}

/** Alerts under the order ticket: one line to make one for the chosen contract, then the ones waiting. */
export default function PriceAlerts(props: { sel: Instr | null; ltp: number }) {
  const list = useAlerts();
  const [price, setPrice] = createSignal("");
  const at = () => Number(price());
  const ok = () => !!props.sel && props.ltp > 0 && at() > 0 && at() !== props.ltp && list().length < MOST;
  const add = () => {
    const s = props.sel;
    if (!ok() || !s) return;
    addAlert({ exchange: s.exchange, token: s.token, symbol: s.symbol, dir: at() > props.ltp ? "above" : "below", price: at() });
    setPrice("");
  };
  return (
    <Show when={props.sel || list().length}>
      <section class="panel overflow-hidden !border-line-strong" aria-label="Price alerts">
        <header class="flex items-baseline gap-2 border-b border-line bg-raised px-3 py-1.5">
          <h2 class="text-[12px] font-semibold text-bright">Price alerts</h2>
          <span class="min-w-0 truncate text-[11px] text-muted">Rings only while Executor is open. Places no order.</span>
        </header>
        <Show when={props.sel}>
          <form class="flex items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <span class="min-w-0 flex-1 truncate text-[12px]"><Symbol code={props.sel!.symbol} /></span>
            <input class="input num !h-[28px] !w-[104px] text-right" inputmode="decimal" aria-label="Alert price" placeholder={props.ltp ? inr(props.ltp) : "Price"}
              value={price()} onInput={(e) => setPrice(typed(e.currentTarget, e.currentTarget.value.replace(/[^\d.]/g, "")))} />
            <button type="submit" class="btn-ghost btn-sm" disabled={!ok()} title={!props.ltp ? "Waiting for a live price" : ok() ? `Ring when the price goes ${at() > props.ltp ? "up to" : "down to"} ${inr(at())}` : "Type a price other than the last one"}>
              <BellPlus size={13} />Alert
            </button>
          </form>
        </Show>
        <Show when={list().length}>
          <ul class="max-h-[180px] overflow-y-auto border-t border-line">
            <For each={list()}>
              {(a) => (
                <li class="flex items-center gap-3 border-b border-line px-3 py-1 text-[12px] last:border-0">
                  <span class="min-w-0 flex-1 truncate"><Symbol code={a.symbol} /></span>
                  <Last exchange={a.exchange} token={a.token} />
                  <span class="num w-[96px] text-right font-semibold text-bright" title={a.dir === "above" ? "Rings at this price or higher" : "Rings at this price or lower"}>{a.dir === "above" ? "≥" : "≤"} {inr(a.price)}</span>
                  <button type="button" class="text-muted hover:text-down" aria-label="Remove alert" onClick={() => removeAlert(a.id)}><X size={13} /></button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
    </Show>
  );
}
