// The basket beside the ticket, and the review that shows every order before any of them is sent.
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Send, X } from "lucide-react";
import { inr } from "../api";
import { useApp } from "../store";
import { clearBasket, inSendOrder, removeLeg, sendBasket, useBasket, type Leg, type Step } from "../basket";
import { getLtp, useTickVersion } from "../ticks";
import { optionOf } from "../premium";
import { shapeOf } from "../payoff";
import { contractOf } from "../contract";
import { ContractName } from "./NoteDetail";
import PremiumFigure from "./PremiumFigure";
import { blocked as guardAgainst } from "../guards";
import { Modal } from "./ui";

const Name = ({ symbol }: { symbol: string }) => { const c = contractOf(symbol); return c ? <ContractName c={c} code={symbol} /> : <b>{symbol}</b>; };
const priceOf = (l: Leg) => l.price || getLtp(l.exchange, l.token) || 0;

/** Net premium, and when every leg is an option of one underlying and expiry, what the whole can make and lose. */
function Summary({ legs }: { legs: Leg[] }) {
  const options = legs.map((l) => ({ l, o: optionOf(l.symbol, l.strike), at: priceOf(l), c: contractOf(l.symbol) }));
  if (!options.length || options.some((x) => !x.o || !x.at)) return null;
  const net = options.reduce((s, x) => s + (x.l.side === "SELL" ? 1 : -1) * x.at * x.l.qty, 0);
  const together = options.every((x) => x.c && x.c.under === options[0].c!.under && x.c.expiry === options[0].c!.expiry);
  const s = together ? shapeOf(options.map((x) => ({ ...x.o!, units: (x.l.side === "BUY" ? 1 : -1) * x.l.qty, avg: x.at }))) : null;
  const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);
  return (
    <dl className="side-figures two" title="At the prices above or the latest price, held to expiry, before charges">
      <div><dt>Net premium</dt><dd><PremiumFigure value={net} /></dd></div>
      <div><dt>Breakeven</dt><dd className="num !text-[13px]">{s?.breakevens.length ? s.breakevens.map((b) => Math.round(b).toLocaleString("en-IN")).join(" and ") : "-"}</dd></div>
      <div><dt>Most you can make</dt><dd className="num money text-up !text-[13px]">{s ? rs(s.maxProfit) : "-"}</dd></div>
      <div><dt>Most you can lose</dt><dd className="num money text-down !text-[13px]">{s ? rs(s.maxLoss) : "-"}</dd></div>
    </dl>
  );
}

function LegLine({ l, step, onRemove }: { l: Leg; step?: Step; onRemove?: () => void }) {
  const look = step?.state === "sent" ? "text-up" : step?.state === "failed" || step?.state === "unsure" ? "text-down" : "text-muted";
  return (
    <li className="border-b border-line px-3 py-1.5 text-[12px] last:border-0">
      <div className="flex items-center gap-2">
        <span className={`side-key ${l.side === "BUY" ? "buy" : "sell"}`}>{l.side === "BUY" ? "Buy" : "Sell"}</span>
        <span className="num font-semibold text-bright">{l.qty}</span>
        <span className="min-w-0 flex-1 truncate"><Name symbol={l.symbol} /></span>
        <span className="num text-muted">{l.price ? inr(l.price) : "Market"}{l.order.sl ? " · with stop loss" : ""}</span>
        {onRemove && <button type="button" className="text-muted hover:text-down" aria-label="Remove from basket" onClick={onRemove}><X size={13} aria-hidden /></button>}
      </div>
      {step && <div className={`mt-0.5 ${look}`}>{step.state === "sending" ? "Sending..." : step.state === "sent" ? `Sent. ${step.text}` : step.state === "unsure" ? `Check the Orders page. ${step.text}` : step.text}</div>}
      {!step && l.unsure && <div className="mt-0.5 text-down">May already be with Angel One. Check the Orders page, then remove it.</div>}
    </li>
  );
}

export default function Basket() {
  const { loggedIn, notify, refresh } = useApp();
  const qc = useQueryClient();
  useTickVersion();
  const legs = useBasket();
  // the legs as they were when the review opened, so sent ones stay listed with their answer
  const [review, setReview] = useState<Leg[] | null>(null);
  const [steps, setSteps] = useState<Record<string, Step>>({});
  const [busy, setBusy] = useState(false);
  const going = useRef(false);

  const blocked = legs.some((l) => l.unsure);
  const send = async () => {
    if (going.current || !review) return;
    going.current = true; setBusy(true);
    try {
      const sent = await sendBasket(review, (id, s) => setSteps((x) => ({ ...x, [id]: s })));
      notify({ level: sent === review.length ? "ok" : "error", cat: "order", title: sent === review.length ? `Basket sent: ${sent} orders` : `Basket stopped: ${sent} of ${review.length} orders sent`,
        message: sent === review.length ? "The Orders page shows what the exchange did with them." : "What was not sent is still in the basket. Check the Orders page." }, true);
    } finally {
      going.current = false; setBusy(false);
      refresh(); qc.invalidateQueries({ queryKey: ["book"] });
    }
  };
  const done = Object.keys(steps).length > 0 && !busy;
  const close = () => { if (!going.current) { setReview(null); setSteps({}); } };

  if (!legs.length && !review) return null;
  return (
    <section className="panel overflow-hidden !border-line-strong" aria-label="Basket">
      <header className="flex items-center gap-2 border-b border-line bg-raised px-3 py-1">
        <h2 className="text-[12px] font-semibold text-bright">Basket</h2>
        <span className="num text-[11px] text-muted">{legs.length}</span>
        <span className="flex-1" />
        <button type="button" className="side-toggle !h-[22px]" disabled={busy || !legs.length} onClick={clearBasket}>Empty</button>
      </header>
      <ul>{inSendOrder(legs).map((l) => <LegLine key={l.id} l={l} onRemove={() => removeLeg(l.id)} />)}</ul>
      <Summary legs={legs} />
      <div className="border-t border-line p-2">
        <button type="button" className="btn-primary w-full justify-center" disabled={!loggedIn || !legs.length || blocked} onClick={() => {
          const stop = legs.map((l) => guardAgainst(l.qty / l.lot)).find(Boolean);
          if (stop) return notify({ level: "error", cat: "risk", title: "Basket blocked by your own limit", message: stop }, true);
          setSteps({}); setReview(inSendOrder(legs));
        }}>
          <Send size={13} aria-hidden />Review {legs.length} order{legs.length > 1 ? "s" : ""}
        </button>
      </div>
      {review && (
        <Modal title="Send basket" onClose={close} width={560}>
          <p className="mb-2 text-[13px] text-muted">Sent one at a time, buys first. No sell is sent until every buy has filled. If one does not go through, the rest are not sent. Nothing is undone automatically.</p>
          <ol className="border border-line">{review.map((l) => <LegLine key={l.id} l={l} step={steps[l.id]} />)}</ol>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="btn-ghost" disabled={busy} onClick={close}>{done ? "Close" : "Back"}</button>
            {!done && <button type="button" className="btn-primary" disabled={busy} onClick={send}><Send size={13} aria-hidden />{busy ? "Sending..." : `Send ${review.length} order${review.length > 1 ? "s" : ""}`}</button>}
          </div>
        </Modal>
      )}
    </section>
  );
}
