import { Star, X } from "lucide-react";
import type { Instr } from "../api";
import { MOST_WATCHED, isWatched, toggleWatch, useWatchlist } from "../watchlist";
import { useLtp } from "../ticks";
import { contractOf } from "../contract";
import { ContractName } from "./NoteDetail";
import { Px } from "./Px";

function Row({ i, chosen, onPick }: { i: Instr; chosen: boolean; onPick: (i: Instr) => void }) {
  const ltp = useLtp(i.exchange, i.token);
  const c = contractOf(i.symbol);
  return (
    <li className={`flex items-center border-b border-line text-[12px] last:border-0 ${chosen ? "bg-raised" : ""}`}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 px-3 py-1 text-left hover:bg-hover" onClick={() => onPick(i)} title="Load into the ticket">
        <span className="min-w-0 flex-1 truncate">{c ? <ContractName c={c} code={i.symbol} /> : <b>{i.symbol}</b>}</span>
        {ltp ? <Px value={ltp} /> : <span className="num text-muted" title="Waiting for a price">-</span>}
      </button>
      <button type="button" className="px-2 text-muted hover:text-down" aria-label={`Remove ${i.symbol} from the watchlist`} onClick={() => toggleWatch(i)}><X size={13} aria-hidden /></button>
    </li>
  );
}

export default function Watchlist({ sel, onPick }: { sel: Instr | null; onPick: (i: Instr) => void }) {
  const list = useWatchlist();
  const on = !!sel && isWatched(list, sel);
  if (!sel && !list.length) return null;
  return (
    <section className="panel overflow-hidden !border-line-strong" aria-label="Watchlist">
      <header className="flex items-center gap-2 border-b border-line bg-raised px-3 py-1">
        <h2 className="text-[12px] font-semibold text-bright">Watchlist</h2>
        <span className="num text-[11px] text-muted">{list.length}</span>
        <span className="flex-1" />
        {sel && (
          <button type="button" className="side-toggle !h-[22px]" aria-pressed={on} disabled={!on && list.length >= MOST_WATCHED} onClick={() => toggleWatch(sel)}>
            <Star size={12} aria-hidden fill={on ? "currentColor" : "none"} className={on ? "text-warn-ink" : ""} />{on ? "Watching" : "Watch this"}
          </button>
        )}
      </header>
      {list.length > 0 && <ul className="max-h-[200px] overflow-y-auto">{list.map((i) => <Row key={i.exchange + i.token} i={i} chosen={sel?.token === i.token && sel.exchange === i.exchange} onPick={onPick} />)}</ul>}
    </section>
  );
}
