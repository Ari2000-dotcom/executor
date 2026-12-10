import { useState } from "react";
import { inr } from "../api";

const KEY = "ex-risk-amount";

/** How many lots keep the loss at the stop within an amount. It only fills the Lots box; nothing is sent. */
export default function RiskSizer({ perLot, lots, accounts, onUse }: { perLot: number; lots: number; accounts: number; onUse: (n: number) => void }) {
  const [risk, setRisk] = useState(() => localStorage.getItem(KEY) ?? "");
  const fits = Number(risk) > 0 ? Math.floor(Number(risk) / (perLot * accounts)) : null;
  return (
    <div className="ticket-risk flex-wrap items-center" title="Counts the loss from the entry price to the stop loss limit price. A fast market can fill worse.">
      <label htmlFor="risk-amount">Lots for a risk of Rs</label>
      <input id="risk-amount" className="input num !h-[26px] !w-[96px] text-right" inputMode="numeric" value={risk} placeholder="5000"
        onChange={(e) => { const v = e.target.value.replace(/\D/g, ""); setRisk(v); localStorage.setItem(KEY, v); }} />
      <span className="flex-1" />
      {fits === null ? <span className="num text-muted">Rs {inr(perLot * accounts)} a lot{accounts > 1 ? ` over ${accounts} accounts` : ""}</span>
        : fits < 1 ? <span className="text-warn-ink">Even 1 lot risks Rs {inr(perLot * accounts)}</span>
        : <button type="button" className="btn-ghost btn-sm" disabled={fits === lots} onClick={() => onUse(fits)}>{fits === lots ? `${fits} lot${fits > 1 ? "s" : ""} set` : `Use ${fits} lot${fits > 1 ? "s" : ""}`}</button>}
    </div>
  );
}
