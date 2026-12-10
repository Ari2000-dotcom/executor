// The pop-up for a new notification. Sonner stacks, animates and swipes them; the card is ours.
import { Toaster, toast } from "sonner";
import { ArrowRight, X } from "lucide-react";
import LevelIcon from "./LevelIcon";
import { ContractName, Marked } from "./NoteDetail";
import { contractOf } from "../contract";
import { LEVEL_WORD, clockOf, type Entry, type Facts } from "../notify";

export const OPEN_LOG = "ex-open-log";
const STAYS_FOR = 6500;

/** Problems stay until closed; good news leaves by itself. Everything is also in the log. */
export function popUp(e: Entry) {
  toast.custom((id) => <Card e={e} close={() => toast.dismiss(id)} />, { duration: sticks(e) ? Infinity : STAYS_FOR });
}
export const clearPopUps = () => { toast.dismiss(); };
const sticks = (e: Entry) => e.level === "error" || e.level === "warn";

/** The contract on its own line, then side, quantity and price as large figures. */
function Ticket({ f }: { f: Facts }) {
  const c = f.symbol ? contractOf(f.symbol) : null;
  const side = f.side?.toUpperCase();
  const figures = [
    ["Qty", f.qty],
    ["Net qty", f.net],
    ["Filled", f.filled],
    f.avg ? ["Avg. price", f.avg] : ["Price", f.price],
    ["Trigger", f.trigger],
  ].filter((x): x is [string, string] => !!x[1]);
  return (
    <div className="pu-ticket">
      <div className="pu-contract">
        {side && <span className={`side-key ${side === "BUY" ? "buy" : "sell"}`}>{side === "BUY" ? "Buy" : "Sell"}</span>}
        {c ? <ContractName c={c} code={f.symbol!} /> : f.symbol && <b>{f.symbol}</b>}
      </div>
      {figures.length > 0 && (
        <div className="pu-figures">
          {figures.map(([name, value]) => (
            <span key={name}><small>{name}</small><b className={`num ${name === "Net qty" ? (value.startsWith("-") ? "text-down" : "text-up") : ""}`}>{value}</b></span>
          ))}
        </div>
      )}
    </div>
  );
}

function Card({ e, close }: { e: Entry; close: () => void }) {
  // the ticket already says which order it is, so the line that repeats it is left out
  const message = e.facts?.symbol ? e.message?.split("\n").filter((l) => !l.includes(e.facts!.symbol!)).join("\n") : e.message;
  const title = e.facts?.symbol ? e.title.replace(/^(Order [a-z]+): (BUY|SELL) .*$/, "$1") : e.title;
  return (
    <div className={`pu lv-${e.level}`} role={e.level === "error" ? "alert" : "status"}>
      <div className="pu-head">
        <span className="pu-badge"><LevelIcon level={e.level} size={17} /></span>
        <div className="min-w-0 flex-1">
          <div className="pu-title"><Marked text={title} /></div>
          <div className="pu-sub"><span className="pu-word">{LEVEL_WORD[e.level]}</span><span className="num">{clockOf(e.at)} IST</span>{e.account && <span className="truncate">{e.account}</span>}</div>
        </div>
        <button type="button" onClick={close} aria-label="Close" className="pu-close"><X size={14} aria-hidden /></button>
      </div>
      {e.facts && <Ticket f={e.facts} />}
      {message && <div className="pu-text line-clamp-4 whitespace-pre-line"><Marked text={message} /></div>}
      {e.hint && <div className="pu-hint"><ArrowRight size={13} aria-hidden />{e.hint}</div>}
      <div className="pu-foot">
        <span className="min-w-0 flex-1 truncate">{e.broker ? `Angel One said: ${e.broker}` : ""}</span>
        <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_LOG))}>Open log</button>
      </div>
      {!sticks(e) && <span className="pu-timer" style={{ animationDuration: `${STAYS_FOR}ms` }} aria-hidden />}
    </div>
  );
}

export default function Toasts() {
  return (
    <Toaster position="bottom-right" visibleToasts={4} gap={10}
      offset={{ bottom: "calc(36px + var(--sq-h, 0px))", right: 12 }}
      mobileOffset={{ bottom: "calc(36px + var(--sq-h, 0px))", right: 12, left: 12 }}
      style={{ "--width": "380px" } as React.CSSProperties} />
  );
}
