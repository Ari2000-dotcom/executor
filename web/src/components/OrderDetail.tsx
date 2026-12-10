// Everything about one order: the order itself, the position it belongs to (open or closed) with the net quantity,
// and every order of the day in the same contract. Opened by clicking an order's row.
import { useQuery } from "@tanstack/react-query";
import { Pencil, X } from "lucide-react";
import { PRODUCT, bookKey, call, inr, num, orderId, posId, sgn, type Book, type Order, type Position } from "../api";
import { useLtp, useTickVersion } from "../ticks";
import { contractOf } from "../contract";
import { Modal } from "./ui";
import { ContractName } from "./NoteDetail";
import { livePnl } from "./PositionsTable";
import { breakeven, optionOf } from "../premium";

export type DetailActions = { modify: (o: Order) => void; cancel: (o: Order) => void; manage: (o: Order) => void; addSl: (p: Position) => void; exit: (p: Position) => void };

const KIND: Record<string, string> = { MARKET: "Market", LIMIT: "Limit", STOPLOSS_LIMIT: "Stop loss limit", STOPLOSS_MARKET: "Stop loss market" };
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-muted");
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
const clock = (o: Order) => (o.updatetime || "").split(" ").pop() || "-";
const money = (v: unknown) => (num(v as string) > 0 ? inr(num(v as string)) : "-");
const done = (o: Order) => /complete/i.test(o._status);

const Side = ({ side }: { side: string }) => <span className={`side-key ${side === "BUY" ? "buy" : "sell"}`}>{side === "BUY" ? "Buy" : "Sell"}</span>;
const Status = ({ o }: { o: Order }) => (
  <span className={`capitalize ${done(o) ? "text-up" : /rejected/i.test(o._status) ? "text-down" : o._open ? "text-warn-ink" : "text-muted"}`}>{o._status}</span>
);
const Figures = ({ items }: { items: [string, React.ReactNode, string?][] }) => (
  <dl className="od-figures">
    {items.map(([name, value, look = ""]) => <div key={name}><dt>{name}</dt><dd className={`num ${look}`}>{value}</dd></div>)}
  </dl>
);

function Holding({ p, mine, added, on, close }: { p: Position; mine: boolean; added: number; on: DetailActions; close: () => void }) {
  const ltp = useLtp(p.exchange, p.token) ?? p.ltp;
  const pnl = livePnl(p);
  const covered = p.sl_qty >= Math.abs(p.net);
  return (
    <section className="od-block" aria-label={`${PRODUCT[p.product] ?? p.product} position`}>
      <header>
        <h3>{PRODUCT[p.product] ?? p.product} position</h3>
        <span className={`od-state ${p.open ? "open" : ""}`}>{p.open ? (p.net > 0 ? "Open · long" : "Open · short") : "Closed"}</span>
        {!mine && <span className="text-muted">other product</span>}
        <span className="flex-1" />
        {p.open && (
          <>
            <button type="button" className="act act-sl" onClick={() => { close(); on.addSl(p); }}>Stop loss</button>
            <button type="button" className="act act-all" onClick={() => { close(); on.exit(p); }}>Exit</button>
          </>
        )}
      </header>
      <Figures items={[
        ["Net qty", signed(p.net), `od-big ${tone(p.net)}`],
        [p.open ? "MTM" : "Booked P&L", <span className="money">{sgn(pnl)}</span>, `od-big ${tone(pnl)}`],
        ["Avg. price", p.open && p.avg ? inr(p.avg) : "-"],
        ["LTP", ltp ? inr(ltp) : "-"],
      ]} />
      <Figures items={[
        ["Bought", p.buyqty], ["Buy avg.", money(p.buyavg)], ["Sold", p.sellqty], ["Sell avg.", money(p.sellavg)],
      ]} />
      {added !== p.net && (
        <div className="od-note text-warn-ink">
          Today's orders add up to {signed(added)}, but the position is {signed(p.net)}, as after a conversion or an order not yet counted. Go by the position.
        </div>
      )}
      {p.open && (
        <div className={`od-note ${covered ? "text-muted" : "font-semibold text-warn-ink"}`}>
          {covered ? "A stop loss covers the whole position." : p.sl_qty ? `Stop loss covers only ${p.sl_qty} of ${Math.abs(p.net)}.` : "No stop loss on this position."}
          {!!p.cfqty && <span className="font-normal text-muted"> {signed(p.cfqty)} was brought forward from earlier days.</span>}
        </div>
      )}
    </section>
  );
}

/** Opened from an order, or from a position (then there is no single order to show first). */
export default function OrderDetail({ order, position, positions, on, onClose }: { order?: Order; position?: Position; positions: Position[]; on: DetailActions; onClose: () => void }) {
  useTickVersion();
  const acct = order?._acct ?? position?._acct;
  const account = acct?.id;
  // the same book the tables show, so it keeps moving while this is open
  const book = useQuery({ queryKey: bookKey(account), queryFn: () => call<Book>("/api/book", undefined, account), refetchInterval: 2000, retry: false }).data;
  const held = book?.positions ?? acct?.positions ?? positions;
  const o = order ? { ...(book?.orders.find((x) => orderId(x) === orderId({ ...order, _acct: undefined })) ?? order), _acct: acct } : null;
  const symbol = o?.tradingsymbol ?? position!.symbol, exchange = o?.exchange ?? position!.exchange, product = o?.producttype ?? position!.product;
  const same = (s: string, e: string) => s === symbol && e === exchange;
  const mine = held.filter((p) => same(p.symbol, p.exchange)).map((p) => ({ ...p, _acct: acct }))
    .sort((a, b) => Number(b.product === product) - Number(a.product === product));

  // every order of the day in this contract, oldest first, with the net quantity after each one that filled
  const running: Record<string, number> = Object.fromEntries(mine.map((p) => [p.product, p.cfqty ?? 0]));
  const history = (book?.orders ?? (o ? [o] : [])).filter((x) => same(x.tradingsymbol, x.exchange))
    .sort((a, b) => clock(a).localeCompare(clock(b)) || String(a.orderid).localeCompare(String(b.orderid)))
    .map((x) => {
      const filled = num(x.filledshares);
      running[x.producttype] = (running[x.producttype] ?? 0) + (x.transactiontype === "BUY" ? filled : -filled);
      return { x, after: filled ? running[x.producttype] : null };
    }).reverse();

  const c = contractOf(symbol);
  const qty = num(o?.quantity), filled = num(o?.filledshares);
  // what changed hands, or would at the order's own price
  const option = optionOf(symbol, o?._strike ?? position?._strike);
  const at = filled ? num(o?.averageprice) : num(o?.price);
  const worth = !o || (/rejected|cancel/i.test(o._status) && !filled) ? 0 : at * (filled || qty);

  return (
    <Modal title={`${o ? `Order ${o.orderid || o.uniqueorderid || ""}` : "Position"}${acct ? ` · ${acct.label}` : ""}`} onClose={onClose} width={640}>
      <div className="od">
        <div className="od-head">
          {o && <Side side={o.transactiontype} />}
          <span className="min-w-0 flex-1 text-[15px]">{c ? <ContractName c={c} code={symbol} /> : <b>{symbol}</b>}</span>
          {o && <Status o={o} />}
        </div>

        {o && <section className="od-block" aria-label="This order">
          <header>
            <h3>This order</h3>
            <span className="text-muted">{KIND[o.ordertype] ?? o.ordertype} · {PRODUCT[o.producttype] ?? o.producttype} · {clock(o)}</span>
            <span className="flex-1" />
            {o._open && !o._app_only && (
              <>
                <button type="button" className="act act-edit" onClick={() => { onClose(); on.modify(o); }}><Pencil size={13} aria-hidden />Modify</button>
                <button type="button" className="act act-exit" onClick={() => on.cancel(o)}><X size={13} aria-hidden />Cancel</button>
              </>
            )}
            {done(o) && filled > 0 && <button type="button" className="act act-conv" onClick={() => { onClose(); on.manage(o); }}>Manage this fill</button>}
          </header>
          <Figures items={[
            ["Quantity", qty, "od-big"],
            ["Filled", filled, `od-big ${filled >= qty && qty ? "text-up" : ""}`],
            ["Pending", o._open ? Math.max(0, qty - filled) : 0, "od-big"],
            ["Avg. fill", money(o.averageprice)],
            ["Price", money(o.price)],
            ["Trigger", money(o.triggerprice)],
          ]} />
          {worth > 0 && (
            <div className="od-note flex flex-wrap items-baseline gap-x-4">
              <span>{!option ? "Order value" : o.transactiontype === "SELL" ? (filled ? "Premium received" : "Premium if filled") : filled ? "Premium paid" : "Premium if filled"} <b className="num money text-[15px] text-bright">Rs {inr(worth)}</b></span>
              <span className="num text-muted">{inr(at)} × {filled || qty} qty{o._lot ? ` (${(filled || qty) / o._lot} lot${(filled || qty) === o._lot ? "" : "s"} × ${o._lot})` : ""}</span>
              {option && <span className="text-muted">Breakeven <b className="num text-bright">{inr(breakeven(option, at))}</b></span>}
            </div>
          )}
          {o._note && <div className={`od-note ${/rejected/i.test(o._status) ? "text-down" : "text-warn-ink"}`}>{o._note}</div>}
          {o._app_only && <div className="od-note text-muted">Set in the Angel One app: change or cancel it there.</div>}
        </section>}

        {mine.length ? mine.map((p) => <Holding key={posId(p)} p={p} mine={p.product === product} added={running[p.product] ?? 0} on={on} close={onClose} />) : (
          <section className="od-block" aria-label="Position">
            <header><h3>Position</h3></header>
            <div className="od-note text-muted">{history.some((h) => h.after !== null) ? "Angel One has not listed a position for this contract yet." : "No position in this contract: nothing of it has filled."}</div>
          </section>
        )}

        <section className="od-block" aria-label="Orders in this contract">
          <header><h3>Orders in this contract today</h3><span className="text-muted">{history.length}</span></header>
          <div className="max-h-[220px] overflow-y-auto">
            {!history.length && <div className="od-note text-muted">No orders today: this position was brought forward.</div>}
            <table className="od-table">
              <thead><tr><th>Time</th><th>Side</th><th className="r">Filled / Qty</th><th className="r">Price</th><th>Status</th><th className="r" title="Net quantity in that product after this order">Net after</th></tr></thead>
              <tbody>
                {history.map(({ x, after }) => (
                  <tr key={orderId(x)} className={o && orderId(x) === orderId({ ...o, _acct: undefined }) ? "this" : ""}>
                    <td className="num text-muted">{clock(x)}</td>
                    <td><Side side={x.transactiontype} /></td>
                    <td className="num r">{num(x.filledshares)} / {num(x.quantity)}</td>
                    <td className="num r">{done(x) ? money(x.averageprice) : money(x.price)}</td>
                    <td><Status o={x} /></td>
                    <td className={`num r font-semibold ${after === null ? "text-faint" : tone(after)}`}>{after === null ? "-" : signed(after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Modal>
  );
}
