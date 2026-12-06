import { Fragment, useMemo } from "react";
import { dash, expiryShort, KIND, num, type Order } from "../api";
import { useLtp } from "../ticks";
import { Empty } from "./ui";
import { Px } from "./Px";
import { ProductTag, StatusTag } from "./Tags";
import type { Density } from "./density";
import { groupRows, type GroupBy } from "./Filters";
import { InstrumentCell } from "./InstrumentCell";

export type OrderHandlers = { modify: (o: Order) => void; cancel: (o: Order) => void; manage: (o: Order) => void };

export const isFilled = (o: Order) => /complete/i.test(o._status) && num(o.filledshares) > 0;

function Row({ o, d, tier, cols, on }: { o: Order; d: Density; tier: number; cols: number; on: OrderHandlers }) {
  const buy = o.transactiontype === "BUY", filled = num(o.filledshares), qty = num(o.quantity);
  const bad = /rejected/i.test(o._status);
  const ltp = useLtp(o.exchange, o._token ?? o.symboltoken ?? undefined);
  const kind = KIND[o.ordertype] ?? o.ordertype;
  const plain = o.ordertype === "LIMIT";
  const sub = [expiryShort(o._expiry), o.exchange].filter(Boolean).join("  ");
  return (
    <Fragment>
      <tr title={`${o.tradingsymbol}  ·  order ${o.orderid}${o.updatetime ? "  ·  " + o.updatetime : ""}${o._note ? "  ·  " + o._note : ""}`}
        className={isFilled(o) ? "cursor-pointer" : ""} onClick={isFilled(o) ? () => on.manage(o) : undefined}>
        {tier === 0 && <td className="dim">{(o.updatetime || "").split(" ").pop()}</td>}
        <td><span className={`inline-block min-w-[46px] rounded-[3px] px-2 py-[3px] text-center text-[11px] leading-none ${buy ? "bg-up/14 text-up" : "bg-down/14 text-down"}`}>{buy ? "BUY" : "SELL"}</span></td>
        <td><InstrumentCell row={o} sub={sub} maxW={tier <= 1 ? 340 : 270} lead={tier >= 2 ? <ProductTag p={o.producttype} /> : undefined} /></td>
        {tier <= 1 && <td><ProductTag p={o.producttype} /></td>}
        <td className="r"><span className="text-bright">{filled}</span><span className="text-muted"> / {qty}</span></td>
        {tier <= 2 && <td className="r">{o._open && ltp ? <Px value={ltp} className="text-ink2" /> : <span className="text-muted">-</span>}</td>}
        <td className="r">
          {!plain && <span className="mr-1.5 text-xs text-muted">{kind}</span>}
          {num(o.price) > 0 ? <span className="text-bright">{dash(o.price)}</span> : plain ? "-" : null}
          {num(o.triggerprice) > 0 && <span className="ml-2 text-xs text-muted">trg. {dash(o.triggerprice)}</span>}
        </td>
        <td><StatusTag o={o} />{num(o.averageprice) > 0 && isFilled(o) && <span className="num ml-2 text-xs text-muted" title="Average fill price">@ {dash(o.averageprice)}</span>}</td>
        <td className="r">
          <span className="acts">
            {o._open && <><button className="mini" onClick={() => on.modify(o)}>Modify</button><button className="mini mini-down" onClick={() => on.cancel(o)}>Cancel</button></>}
            {isFilled(o) && <button className="mini" onClick={(e) => { e.stopPropagation(); on.manage(o); }}>Manage</button>}
          </span>
        </td>
      </tr>
      {d === "roomy" && o._note && <tr className="note"><td colSpan={cols} className={`pl-4 ${bad ? "text-down" : "text-muted"}`}>{o._note}</td></tr>}
    </Fragment>
  );
}

/** One order book in the manner of Kite: time, side, instrument, product, filled / total, live price, order price, status.
 *  Buttons appear on hover. Columns drop as the table narrows so nothing is cut off at the edge. */
export default function OrdersTable({ rows, d, width, group = "none", on, empty }: {
  rows: Order[]; d: Density; width: number; group?: GroupBy; on: OrderHandlers; empty: string;
}) {
  const groups = useMemo(() => groupRows(rows, group, (o) => (group === "under" ? o._under : o._expiry ?? "")), [rows, group]);
  // 0 wide ... 3 narrow
  const tier = width === 0 || width >= 1100 ? 0 : width >= 940 ? 1 : width >= 760 ? 2 : 3;
  const cols = 7 + (tier === 0 ? 1 : 0) + (tier <= 1 ? 1 : 0) + (tier <= 2 ? 1 : 0) - 1;
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <table className="bt" data-d={d}>
      <thead><tr>
        {tier === 0 && <th className="l">Time</th>}<th className="l">Type</th><th className="l">Instrument</th>{tier <= 1 && <th className="l">Product</th>}
        <th className="r">Qty.</th>{tier <= 2 && <th className="r">LTP</th>}<th className="r">Price</th><th className="l">Status</th><th />
      </tr></thead>
      <tbody>
        {groups.map((g) => (
          <Fragment key={g.label}>
            {group !== "none" && <tr className="grp"><td colSpan={cols}>{group === "expiry" ? expiryShort(g.label) : g.label}<span className="ml-3 text-muted">{g.rows.length} orders, {g.rows.filter((o) => o._open).length} open</span></td></tr>}
            {g.rows.map((o) => <Row key={String(o.orderid)} o={o} d={d} tier={tier} cols={cols} on={on} />)}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
