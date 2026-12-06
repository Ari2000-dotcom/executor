import { Fragment, useMemo } from "react";
import { dash, expiryShort, KIND, niceName, num, PRODUCT, type Order } from "../api";
import { Empty } from "./ui";
import type { Density } from "./density";
import { groupRows, type GroupBy } from "./Filters";
import { InstrumentCell } from "./InstrumentCell";

export type OrderHandlers = { modify: (o: Order) => void; cancel: (o: Order) => void; manage: (o: Order) => void };

const tone = (o: Order) =>
  /rejected/i.test(o._status) ? "text-down bg-down/12" : /cancelling/i.test(o._status) ? "text-warn-ink bg-warn" :
  o._open ? "text-accent bg-accent/12" : /complete/i.test(o._status) ? "text-up bg-up/12" : "text-ink2 bg-white/6";

export const isFilled = (o: Order) => /complete/i.test(o._status) && num(o.filledshares) > 0;

/** One order book. Roomy rows have two-line cells; compact and tight put everything on one line.
 *  Columns merge or drop as the table gets narrower, so nothing is ever cut off at the right edge. */
export default function OrdersTable({ rows, d, width, group = "none", on, empty }: {
  rows: Order[]; d: Density; width: number; group?: GroupBy; on: OrderHandlers; empty: string;
}) {
  const groups = useMemo(() => groupRows(rows, group, (o) => (group === "under" ? o._under : o._expiry ?? "")), [rows, group]);
  const roomy = d === "roomy";
  // 0 wide ... 4 narrow. Thresholds leave room for the action buttons, which are the last thing that may be cut.
  const tier = width === 0 || width >= 1300 ? 0 : width >= 1120 ? 1 : width >= 980 ? 2 : width >= 800 ? 3 : 4;
  const showTime = tier === 0, showAvg = tier <= 2, showType = tier <= 1, mergeQty = tier >= 4, mergeTrig = tier >= 4;
  const cols = 6 + (showTime ? 1 : 0) + (showAvg ? 1 : 0) + (showType ? 1 : 0) + (mergeQty ? 0 : 1) + (mergeTrig ? 0 : 1);
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <table className="bt" data-d={d}>
      <thead><tr>
        <th className="l">Side</th>{!mergeQty && <th className="r">Qty</th>}<th className="l">Instrument</th>{showType && <th className="l">Type</th>}
        <th className="r">{showType ? "Limit" : "Price"}</th>{!mergeTrig && <th className="r">Trigger</th>}{showAvg && <th className="r">Avg fill</th>}
        <th className="l">Status</th>{showTime && <th className="l">Time</th>}<th />
      </tr></thead>
      <tbody>
        {groups.map((g) => (
          <Fragment key={g.label}>
            {group !== "none" && <tr className="grp"><td colSpan={cols}>{group === "expiry" ? expiryShort(g.label) : g.label}<span className="ml-3 text-muted">{g.rows.length} orders, {g.rows.filter((o) => o._open).length} open</span></td></tr>}
            {g.rows.map((o) => {
              const buy = o.transactiontype === "BUY", filled = num(o.filledshares), qty = num(o.quantity), bad = /rejected/i.test(o._status);
              const prod = (PRODUCT[o.producttype] ?? o.producttype).replace("Carry forward", "Carry fwd");
              const sub = tier >= 2 ? expiryShort(o._expiry) : [expiryShort(o._expiry), prod].filter(Boolean).join("  ·  ");
              const qtyText = <>{qty}{filled > 0 && filled < qty && <span className="ml-1 text-xs text-muted">({filled})</span>}</>;
              return (
                <Fragment key={String(o.orderid)}>
                  <tr title={`${o.tradingsymbol}  ·  order ${o.orderid}  ·  ${prod}${o.updatetime ? "  ·  " + o.updatetime : ""}${o._note ? "  ·  " + o._note : ""}`}
                    className={isFilled(o) ? "cursor-pointer" : ""} onClick={isFilled(o) ? () => on.manage(o) : undefined}>
                    <td><span className={`inline-block min-w-[46px] rounded-[4px] px-2 py-[3px] text-center text-xs ${buy ? "bg-up/14 text-up" : "bg-down/14 text-down"}`}>{buy ? "BUY" : "SELL"}</span>
                      {mergeQty && <span className="num ml-2 text-bright">{qtyText}</span>}</td>
                    {!mergeQty && <td className="r text-bright">{qtyText}</td>}
                    <td><InstrumentCell name={niceName(o)} sub={sub} roomy={roomy} maxW={tier <= 1 ? 340 : tier === 2 ? 270 : 220} /></td>
                    {showType && <td className="dim">{KIND[o.ordertype] ?? o.ordertype}</td>}
                    <td className="r">
                      {!showType && <span className="mr-1.5 text-xs text-muted">{KIND[o.ordertype] ?? o.ordertype}</span>}{dash(o.price)}
                      {mergeTrig && num(o.triggerprice) > 0 && <span className="ml-1.5 text-xs text-muted">trig {dash(o.triggerprice)}</span>}
                    </td>
                    {!mergeTrig && <td className="r">{dash(o.triggerprice)}</td>}
                    {showAvg && <td className="r">{dash(o.averageprice)}</td>}
                    <td className={roomy || tier >= 2 ? "" : "note-inline"}>
                      <span className={`inline-block rounded-[4px] px-2 py-[3px] text-xs ${tone(o)}`}>{o._status.replace(/^./, (c) => c.toUpperCase())}</span>
                      {!showAvg && num(o.averageprice) > 0 && <span className="num ml-2 text-xs text-muted" title="Average fill price">@ {dash(o.averageprice)}</span>}
                      {!roomy && tier < 2 && o._note && <span className={`ml-2 text-xs ${bad ? "text-down" : "text-muted"}`}>{o._note}</span>}
                    </td>
                    {showTime && <td className="dim">{(o.updatetime || "").split(" ").pop()}</td>}
                    <td className="r">
                      {o._open && <><button className="mini" onClick={() => on.modify(o)}>Modify</button><button className="mini mini-down" onClick={() => on.cancel(o)}>Cancel</button></>}
                      {isFilled(o) && <button className="mini" onClick={(e) => { e.stopPropagation(); on.manage(o); }}>Manage</button>}
                    </td>
                  </tr>
                  {(roomy || tier >= 2) && o._note && <tr className="note"><td colSpan={cols} className={`pl-4 ${bad ? "text-down" : "text-muted"}`}>{o._note}</td></tr>}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}
