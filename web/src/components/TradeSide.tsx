// Beside the order ticket: what you already hold and what is already waiting in this contract, so nothing is sent
// blind. Exit, stop loss, modify and cancel are the very same actions as in the tables.
import { Pencil, X } from "lucide-react";
import { PRODUCT, api, inr, num, orderId, posId, sgn, type Instr, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useLtp, useTickVersion } from "../ticks";
import { contractOf } from "../contract";
import { ContractName } from "./NoteDetail";
import { livePnl } from "./PositionsTable";
import { useOrderActions } from "./OrderActions";
import { breakeven, optionOf } from "../premium";

const Name = ({ symbol }: { symbol: string }) => { const c = contractOf(symbol); return c ? <ContractName c={c} code={symbol} /> : <b>{symbol}</b>; };
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-muted");
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

function Holding({ p, on }: { p: Position; on: ReturnType<typeof useOrderActions>["positions"] }) {
  const ltp = useLtp(p.exchange, p.token) ?? p.ltp;
  const covered = p.sl_qty >= Math.abs(p.net);
  const option = optionOf(p.symbol, p._strike);
  return (
    <div className="border-b border-line last:border-0">
      <dl className="side-figures">
        <div><dt>Net qty</dt><dd className={`num ${tone(p.net)}`}>{signed(p.net)}</dd></div>
        <div><dt>Avg. price</dt><dd className="num">{p.avg ? inr(p.avg) : "-"}</dd></div>
        <div><dt>LTP</dt><dd className="num">{ltp ? inr(ltp) : "-"}</dd></div>
        <div><dt>MTM</dt><dd className={`num money ${tone(livePnl(p))}`}>{sgn(livePnl(p))}</dd></div>
      </dl>
      {option && p.avg > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-4 border-b border-line px-3 py-1.5 text-[12px] text-muted">
          <span>{p.net < 0 ? "Premium received" : "Premium paid"} <b className="num money text-bright">Rs {inr(p.avg * Math.abs(p.net))}</b></span>
          <span className="num">{inr(p.avg)} × {Math.abs(p.net)} qty</span>
          <span>Breakeven <b className="num text-bright">{inr(breakeven(option, p.avg))}</b></span>
        </div>
      )}
      <div className="flex items-center gap-2 px-3 py-1.5 text-[12px]">
        <span className="text-muted">{PRODUCT[p.product] ?? p.product}</span>
        <span className={covered ? "text-muted" : "font-semibold text-warn-ink"}>
          {covered ? "Stop loss in place" : p.sl_qty ? `Stop loss on ${p.sl_qty} of ${Math.abs(p.net)}` : "No stop loss"}
        </span>
        <span className="flex-1" />
        <button type="button" className="act act-sl" onClick={() => on.addSl(p)}>Stop loss</button>
        <button type="button" className="act act-all" onClick={() => on.exit(p)}>Exit</button>
      </div>
    </div>
  );
}

function Waiting({ o, on }: { o: Order; on: ReturnType<typeof useOrderActions>["orders"] }) {
  const at = num(o.triggerprice) > 0 ? `trigger ${inr(num(o.triggerprice))}` : num(o.price) > 0 ? inr(num(o.price)) : "market";
  return (
    <li data-row={orderId(o)} className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px] last:border-0">
      <span className={`side-key ${o.transactiontype === "BUY" ? "buy" : "sell"}`}>{o.transactiontype === "BUY" ? "Buy" : "Sell"}</span>
      <span className="num font-semibold text-bright">{o.quantity}</span>
      <span className="num min-w-0 flex-1 truncate text-muted">{at} · {o._status}</span>
      {o._app_only ? <span className="text-muted">in Angel One</span> : <>
        <button type="button" className="act" aria-label="Modify order" title="Modify" onClick={() => on.modify(o)}><Pencil size={12} aria-hidden /></button>
        <button type="button" className="act act-all" aria-label="Cancel order" title="Cancel" onClick={() => on.cancel(o)}><X size={12} aria-hidden /></button>
      </>}
    </li>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="panel overflow-hidden !border-line-strong" aria-label={title}>
      <header className="flex items-baseline gap-2 border-b border-line bg-raised px-3 py-1.5">
        <h2 className="text-[12px] font-semibold text-bright">{title}</h2>
        {note && <span className="min-w-0 truncate text-[11px] text-muted">{note}</span>}
      </header>
      {children}
    </section>
  );
}

export default function TradeSide({ sel, onPick }: { sel: Instr | null; onPick: (i: Instr) => void }) {
  const { loggedIn, fail, session } = useApp();
  useTickVersion();
  const book = useBook().data;
  const positions = book?.positions ?? [];
  const acts = useOrderActions(positions);
  if (!loggedIn || !book) return null;

  const same = (exchange: string, token: string | null | undefined) => !!sel && exchange === sel.exchange && token === sel.token;
  const open = positions.filter((p) => p.open);
  const held = open.filter((p) => same(p.exchange, p.token));
  const waiting = book.orders.filter((o) => o._open && same(o.exchange, o._token ?? o.symboltoken));
  const others = open.filter((p) => !same(p.exchange, p.token));
  // the ticket needs the whole instrument (lot, tick, freeze), which the search has
  const load = async (p: Position) => {
    try {
      const found = (await api.search(p.symbol)).find((i) => i.token === p.token && i.exchange === p.exchange);
      if (found) onPick(found); else fail({ code: "", title: "Could not load that contract", message: "Search for it above.", hint: "", broker: "" });
    } catch (e) { fail(e); }
  };

  return (
    <>
      {sel && (
        <Section title="Your position" note={session?.client ?? undefined}>
          {held.length ? held.map((p) => <Holding key={posId(p)} p={p} on={acts.positions} />)
            : <p className="px-3 py-2 text-[12px] text-muted">Nothing open in this contract.</p>}
        </Section>
      )}
      {waiting.length > 0 && (
        <Section title="Waiting orders" note="in this contract">
          <ul>{waiting.map((o) => <Waiting key={orderId(o)} o={o} on={acts.orders} />)}</ul>
        </Section>
      )}
      {others.length > 0 && (
        <Section title={sel ? "Other open positions" : "Open positions"} note="click to load">
          <ul className="max-h-[220px] overflow-y-auto">
            {others.map((p) => (
              <li key={posId(p)} className="border-b border-line last:border-0">
                <button type="button" className="flex w-full items-center gap-3 px-3 py-1 text-left text-[12px] hover:bg-hover" onClick={() => load(p)}>
                  <span className="min-w-0 flex-1 truncate"><Name symbol={p.symbol} /></span>
                  <span className={`num ${tone(p.net)}`}>{signed(p.net)}</span>
                  <span className={`num money w-[84px] text-right ${tone(livePnl(p))}`}>{sgn(livePnl(p))}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {acts.dialogs}
    </>
  );
}
