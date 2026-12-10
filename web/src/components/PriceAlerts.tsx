import { useState } from "react";
import { BellPlus, X } from "lucide-react";
import { inr, type Instr } from "../api";
import { MOST, addAlert, removeAlert, useAlerts } from "../alerts";
import { useLtp } from "../ticks";
import { contractOf } from "../contract";
import { ContractName } from "./NoteDetail";

const Name = ({ symbol }: { symbol: string }) => { const c = contractOf(symbol); return c ? <ContractName c={c} code={symbol} /> : <b>{symbol}</b>; };

function Last({ exchange, token }: { exchange: string; token: string }) {
  const p = useLtp(exchange, token);
  return <span className="num text-muted" title="Last price">{p ? inr(p) : "-"}</span>;
}

/** Alerts under the order ticket: one line to make one for the chosen contract, then the ones waiting. */
export default function PriceAlerts({ sel, ltp }: { sel: Instr | null; ltp: number }) {
  const list = useAlerts();
  const [price, setPrice] = useState("");
  if (!sel && !list.length) return null;
  const at = Number(price);
  const ok = !!sel && ltp > 0 && at > 0 && at !== ltp && list.length < MOST;
  const add = () => {
    if (!ok) return;
    addAlert({ exchange: sel!.exchange, token: sel!.token, symbol: sel!.symbol, dir: at > ltp ? "above" : "below", price: at });
    setPrice("");
  };
  return (
    <section className="panel overflow-hidden !border-line-strong" aria-label="Price alerts">
      <header className="flex items-baseline gap-2 border-b border-line bg-raised px-3 py-1.5">
        <h2 className="text-[12px] font-semibold text-bright">Price alerts</h2>
        <span className="min-w-0 truncate text-[11px] text-muted">Rings only while Executor is open. Places no order.</span>
      </header>
      {sel && (
        <form className="flex items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <span className="min-w-0 flex-1 truncate text-[12px]"><Name symbol={sel.symbol} /></span>
          <input className="input num !h-[28px] !w-[104px] text-right" inputMode="decimal" aria-label="Alert price" placeholder={ltp ? inr(ltp) : "Price"}
            value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))} />
          <button type="submit" className="btn-ghost btn-sm" disabled={!ok} title={!ltp ? "Waiting for a live price" : ok ? `Ring when the price goes ${at > ltp ? "up to" : "down to"} ${inr(at)}` : "Type a price other than the last one"}>
            <BellPlus size={13} aria-hidden />Alert
          </button>
        </form>
      )}
      {list.length > 0 && (
        <ul className="max-h-[180px] overflow-y-auto border-t border-line">
          {list.map((a) => (
            <li key={a.id} className="flex items-center gap-3 border-b border-line px-3 py-1 text-[12px] last:border-0">
              <span className="min-w-0 flex-1 truncate"><Name symbol={a.symbol} /></span>
              <Last exchange={a.exchange} token={a.token} />
              <span className="num w-[96px] text-right font-semibold text-bright" title={a.dir === "above" ? "Rings at this price or higher" : "Rings at this price or lower"}>{a.dir === "above" ? "≥" : "≤"} {inr(a.price)}</span>
              <button type="button" className="text-muted hover:text-down" aria-label="Remove alert" onClick={() => removeAlert(a.id)}><X size={13} aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
