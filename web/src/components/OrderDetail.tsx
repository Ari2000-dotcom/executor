// Everything about one order: the order itself, the position it belongs to (open or closed) with the net quantity,
// and every order of the day in the same contract. Opened by clicking an order's row.
import { createMemo, Show, type JSX } from "solid-js";
import Pencil from "lucide-solid/icons/pencil";
import X from "lucide-solid/icons/x";
import { PRODUCT, bookKey, brokerName, call, inr, num, orderId, posId, sgn, type Book, type Order, type Position } from "../api";
import { createQuery } from "../query";
import { useLtp, useTickVersion } from "../ticks";
import { contractOf } from "../contract";
import { Keyed } from "../ext";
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

const Side = (props: { side: string }) => <span class={`side-key ${props.side === "BUY" ? "buy" : "sell"}`}>{props.side === "BUY" ? "Buy" : "Sell"}</span>;
const Status = (props: { o: Order }) => (
  <span class={`capitalize ${done(props.o) ? "text-up" : /rejected/i.test(props.o._status) ? "text-down" : props.o._open ? "text-warn-ink" : "text-muted"}`}>{props.o._status}</span>
);
const Figure = (props: { name: string; look?: string; children: JSX.Element }) => <div><dt>{props.name}</dt><dd class={`num ${props.look ?? ""}`}>{props.children}</dd></div>;

function Holding(props: { p: Position; mine: boolean; added: number; on: DetailActions; close: () => void }) {
  const tick = useLtp(() => props.p.exchange, () => props.p.token);
  const ticks = useTickVersion();
  const ltp = () => tick() ?? props.p.ltp;
  const pnl = () => { ticks(); tick(); return livePnl(props.p); };
  const covered = () => props.p.sl_qty >= Math.abs(props.p.net);
  const product = () => PRODUCT[props.p.product] ?? props.p.product;
  return (
    <section class="od-block" aria-label={`${product()} position`}>
      <header>
        <h3>{product()} position</h3>
        <span class={`od-state ${props.p.open ? "open" : ""}`}>{props.p.open ? (props.p.net > 0 ? "Open · long" : "Open · short") : "Closed"}</span>
        {!props.mine && <span class="text-muted">other product</span>}
        <span class="flex-1" />
        <Show when={props.p.open}>
          <button type="button" class="act act-sl" onClick={() => { const p = props.p, on = props.on; props.close(); on.addSl(p); }}>Stop loss</button>
          <button type="button" class="act act-all" onClick={() => { const p = props.p, on = props.on; props.close(); on.exit(p); }}>Exit</button>
        </Show>
      </header>
      <dl class="od-figures">
        <Figure name="Net qty" look={`od-big ${tone(props.p.net)}`}>{signed(props.p.net)}</Figure>
        <Figure name={props.p.open ? "MTM" : "Booked P&L"} look={`od-big ${tone(pnl())}`}><span class="money">{sgn(pnl())}</span></Figure>
        <Figure name="Avg. price">{props.p.open && props.p.avg ? inr(props.p.avg) : "-"}</Figure>
        <Figure name="LTP">{ltp() ? inr(ltp()) : "-"}</Figure>
      </dl>
      <dl class="od-figures">
        <Figure name="Bought">{props.p.buyqty}</Figure>
        <Figure name="Buy avg.">{money(props.p.buyavg)}</Figure>
        <Figure name="Sold">{props.p.sellqty}</Figure>
        <Figure name="Sell avg.">{money(props.p.sellavg)}</Figure>
      </dl>
      {props.added !== props.p.net && (
        <div class="od-note text-warn-ink">
          Today's orders add up to {signed(props.added)}, but the position is {signed(props.p.net)}, as after a conversion or an order not yet counted. Go by the position.
        </div>
      )}
      {props.p.open && (
        <div class={`od-note ${covered() ? "text-muted" : "font-semibold text-warn-ink"}`}>
          {covered() ? "A stop loss covers the whole position." : props.p.sl_qty ? `Stop loss covers only ${props.p.sl_qty} of ${Math.abs(props.p.net)}.` : "No stop loss on this position."}
          {!!props.p.cfqty && <span class="font-normal text-muted"> {signed(props.p.cfqty)} was brought forward from earlier days.</span>}
        </div>
      )}
    </section>
  );
}

/** Opened from an order, or from a position (then there is no single order to show first). */
export default function OrderDetail(props: { order?: Order; position?: Position; positions: Position[]; on: DetailActions; onClose: () => void }) {
  // what it was opened from does not change while it is open
  const order = props.order, position = props.position;
  const acct = order?._acct ?? position?._acct;
  const account = acct?.id;
  // the same book the tables show, so it keeps moving while this is open
  const q = createQuery(() => ({ queryKey: bookKey(account), queryFn: () => call<Book>("/api/book", undefined, account), refetchInterval: 2000, retry: false }));
  const book = () => q.data;
  const held = () => book()?.positions ?? acct?.positions ?? props.positions;
  const o = createMemo(() => (order ? { ...(book()?.orders.find((x) => orderId(x) === orderId({ ...order, _acct: undefined })) ?? order), _acct: acct } : null));
  const symbol = order?.tradingsymbol ?? position!.symbol, exchange = order?.exchange ?? position!.exchange, product = order?.producttype ?? position!.product;
  const same = (s: string, e: string) => s === symbol && e === exchange;
  const mine = createMemo(() => held().filter((p) => same(p.symbol, p.exchange)).map((p) => ({ ...p, _acct: acct }))
    .sort((a, b) => Number(b.product === product) - Number(a.product === product)));

  // every order of the day in this contract, oldest first, with the net quantity after each one that filled
  const day = createMemo(() => {
    const running: Record<string, number> = Object.fromEntries(mine().map((p) => [p.product, p.cfqty ?? 0]));
    const one = o();
    const history = (book()?.orders ?? (one ? [one] : [])).filter((x) => same(x.tradingsymbol, x.exchange))
      .sort((a, b) => clock(a).localeCompare(clock(b)) || String(a.orderid).localeCompare(String(b.orderid)))
      .map((x) => {
        const filled = num(x.filledshares);
        running[x.producttype] = (running[x.producttype] ?? 0) + (x.transactiontype === "BUY" ? filled : -filled);
        return { x, after: filled ? running[x.producttype] : null };
      }).reverse();
    return { history, running };
  });

  const c = contractOf(symbol);
  const qty = () => num(o()?.quantity), filled = () => num(o()?.filledshares);
  // what changed hands, or would at the order's own price
  const option = optionOf(symbol, order?._strike ?? position?._strike);
  const at = () => (filled() ? num(o()?.averageprice) : num(o()?.price));
  const worth = () => { const x = o(); return !x || (/rejected|cancel/i.test(x._status) && !filled()) ? 0 : at() * (filled() || qty()); };
  const shares = () => filled() || qty();

  return (
    <Modal title={`${order ? `Order ${order.orderid || order.uniqueorderid || ""}` : "Position"}${acct ? ` · ${acct.label}` : ""}`} onClose={props.onClose} width={640}>
      <div class="od">
        <div class="od-head">
          <Show when={o()}><Side side={o()!.transactiontype} /></Show>
          <span class="min-w-0 flex-1 text-[15px]">{c ? <ContractName c={c} code={symbol} /> : <b>{symbol}</b>}</span>
          <Show when={o()}><Status o={o()!} /></Show>
        </div>

        <Show when={o()}>
          <section class="od-block" aria-label="This order">
            <header>
              <h3>This order</h3>
              <span class="text-muted">{KIND[o()!.ordertype] ?? o()!.ordertype} · {PRODUCT[o()!.producttype] ?? o()!.producttype} · {clock(o()!)}</span>
              <span class="flex-1" />
              <Show when={o()!._open && !o()!._app_only}>
                <button type="button" class="act act-edit" onClick={() => { const x = o()!, on = props.on; props.onClose(); on.modify(x); }}><Pencil size={13} />Modify</button>
                <button type="button" class="act act-exit" onClick={() => props.on.cancel(o()!)}><X size={13} />Cancel</button>
              </Show>
              <Show when={done(o()!) && filled() > 0}><button type="button" class="act act-conv" onClick={() => { const x = o()!, on = props.on; props.onClose(); on.manage(x); }}>Manage this fill</button></Show>
            </header>
            <dl class="od-figures">
              <Figure name="Quantity" look="od-big">{qty()}</Figure>
              <Figure name="Filled" look={`od-big ${filled() >= qty() && qty() ? "text-up" : ""}`}>{filled()}</Figure>
              <Figure name="Pending" look="od-big">{o()!._open ? Math.max(0, qty() - filled()) : 0}</Figure>
              <Figure name="Avg. fill">{money(o()!.averageprice)}</Figure>
              <Figure name="Price">{money(o()!.price)}</Figure>
              <Figure name="Trigger">{money(o()!.triggerprice)}</Figure>
            </dl>
            <Show when={worth() > 0}>
              <div class="od-note flex flex-wrap items-baseline gap-x-4">
                <span>{!option ? "Order value" : o()!.transactiontype === "SELL" ? (filled() ? "Premium received" : "Premium if filled") : filled() ? "Premium paid" : "Premium if filled"} <b class="num money text-[15px] text-bright">Rs {inr(worth())}</b></span>
                <span class="num text-muted">{inr(at())} × {shares()} qty{o()!._lot ? ` (${shares() / o()!._lot!} lot${shares() === o()!._lot ? "" : "s"} × ${o()!._lot})` : ""}</span>
                {option && <span class="text-muted">Breakeven <b class="num text-bright">{inr(breakeven(option, at()))}</b></span>}
              </div>
            </Show>
            {o()!._note && <div class={`od-note ${/rejected/i.test(o()!._status) ? "text-down" : "text-warn-ink"}`}>{o()!._note}</div>}
            {o()!._app_only && <div class="od-note text-muted">Set in the Angel One app: change or cancel it there.</div>}
          </section>
        </Show>

        <Show when={mine().length} fallback={
          <section class="od-block" aria-label="Position">
            <header><h3>Position</h3></header>
            <div class="od-note text-muted">{day().history.some((h) => h.after !== null) ? `${brokerName} has not listed a position for this contract yet.` : "No position in this contract: nothing of it has filled."}</div>
          </section>
        }>
          <Keyed each={mine()} by={posId}>{(p) => <Holding p={p()} mine={p().product === product} added={day().running[p().product] ?? 0} on={props.on} close={props.onClose} />}</Keyed>
        </Show>

        <section class="od-block" aria-label="Orders in this contract">
          <header><h3>Orders in this contract today</h3><span class="text-muted">{day().history.length}</span></header>
          <div class="max-h-[220px] overflow-y-auto">
            {!day().history.length && <div class="od-note text-muted">No orders today: this position was brought forward.</div>}
            <table class="od-table">
              <thead><tr><th>Time</th><th>Side</th><th class="r">Filled / Qty</th><th class="r">Price</th><th>Status</th><th class="r" title="Net quantity in that product after this order">Net after</th></tr></thead>
              <tbody>
                <Keyed each={day().history} by={(h) => orderId(h.x)}>
                  {(h, key) => (
                    <tr class={order && key === orderId({ ...order, _acct: undefined }) ? "this" : ""}>
                      <td class="num text-muted">{clock(h().x)}</td>
                      <td><Side side={h().x.transactiontype} /></td>
                      <td class="num r">{num(h().x.filledshares)} / {num(h().x.quantity)}</td>
                      <td class="num r">{done(h().x) ? money(h().x.averageprice) : money(h().x.price)}</td>
                      <td><Status o={h().x} /></td>
                      <td class={`num r font-semibold ${h().after === null ? "text-faint" : tone(h().after!)}`}>{h().after === null ? "-" : signed(h().after!)}</td>
                    </tr>
                  )}
                </Keyed>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Modal>
  );
}
