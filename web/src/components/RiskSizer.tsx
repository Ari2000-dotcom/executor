import { createSignal } from "solid-js";
import { inr } from "../api";
import { typed } from "../ext";

const KEY = "ex-risk-amount";

/** How many lots keep the loss at the stop within an amount. It only fills the Lots box; nothing is sent. */
export default function RiskSizer(props: { perLot: number; lots: number; accounts: number; onUse: (n: number) => void }) {
  const [risk, setRisk] = createSignal(localStorage.getItem(KEY) ?? "");
  const each = () => props.perLot * props.accounts;
  const fits = () => (Number(risk()) > 0 ? Math.floor(Number(risk()) / each()) : null);
  return (
    <div class="ticket-risk flex-wrap items-center" title="Counts the loss from the entry price to the stop loss limit price. A fast market can fill worse.">
      <label for="risk-amount">Lots for a risk of Rs</label>
      <input id="risk-amount" class="input num !h-[26px] !w-[96px] text-right" inputmode="numeric" value={risk()} placeholder="5000"
        onInput={(e) => { const v = typed(e.currentTarget, e.currentTarget.value.replace(/\D/g, "")); setRisk(v); localStorage.setItem(KEY, v); }} />
      <span class="flex-1" />
      {fits() === null ? <span class="num text-muted">Rs {inr(each())} a lot{props.accounts > 1 ? ` over ${props.accounts} accounts` : ""}</span>
        : fits()! < 1 ? <span class="text-warn-ink">Even 1 lot risks Rs {inr(each())}</span>
        : <button type="button" class="btn-ghost btn-sm" disabled={fits() === props.lots} onClick={() => props.onUse(fits()!)}>{fits() === props.lots ? `${fits()} lot${fits()! > 1 ? "s" : ""} set` : `Use ${fits()} lot${fits()! > 1 ? "s" : ""}`}</button>}
    </div>
  );
}
