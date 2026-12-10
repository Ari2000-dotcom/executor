import { useMemo, useRef } from "react";
import { Pencil, Settings2, ShieldPlus, X } from "lucide-react";
import { dash, expiryKey, expiryShort, KIND, niceName, num, orderId, units, type Order, type Position } from "../api";
import { useBook } from "../hooks";
import { useLtp } from "../ticks";
import { useGoing } from "../motion";
import Flag from "./Flag";
import { Px } from "./Px";
import DataGrid, { type Col } from "./DataGrid";
import { ProductTag, productWord, StatusTag } from "./Tags";
import type { Density } from "./density";
import type { GroupBy } from "./Filters";
import { instrumentKey, Name } from "./InstrumentCell";
import { SideTag } from "./ui";
import { accountCol, underContract } from "./PositionsTable";

export type OrderHandlers = { modify: (o: Order) => void; cancel: (o: Order) => void; manage: (o: Order) => void; view: (o: Order) => void };

export const isFilled = (o: Order) => /complete/i.test(o._status) && num(o.filledshares) > 0;
const dead = (o: Order) => /rejected|cancel/i.test(o._status);
const time = (o: Order) => (o.updatetime || "").split(" ").pop() ?? "";
// "14:56:32" belongs to the 2 PM hour
const hourOf = (o: Order) => (/^\d{2}:/.test(time(o)) ? time(o).slice(0, 2) : "");
const clock = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "AM" : "PM"}`;
const hourName = (key: string) => (/^\d{2}$/.test(key) ? <>{clock(+key)}<span className="num ml-2 font-normal text-muted">{key}:00 – {key}:59</span></> : "No time");
const latestFirst = (a: string, b: string) => b.localeCompare(a);
const dashCell = <span className="text-muted">-</span>;

function Ltp({ o }: { o: Order }) {
  const ltp = useLtp(o.exchange, o._token ?? o.symboltoken ?? undefined);
  return o._open && ltp ? <Px value={ltp} /> : dashCell;
}

/** Is the position this order built still open without a stop loss for all of it? */
const unprotected = (o: Order, positions: Position[]) => {
  const key = `${o.exchange}|${o._token ?? o.symboltoken ?? ""}|${o.producttype}`;
  const p = positions.find((x) => x.key === key);
  // only the orders that built the position offer it: a closing order has the opposite side
  return !!p && p.open && p.sl_qty < Math.abs(p.net) && (o.transactiontype === "BUY") === (p.net > 0);
};

function columns(on: { current: OrderHandlers }, held: { current: Position[] }, digits: { current: number }): Col<Order>[] {
  return [
    { id: "time", head: "Time", size: 68, value: time, cell: (o) => <span className="num text-muted">{time(o)}</span> },
    { id: "side", head: "Side", size: 60, value: (o) => o.transactiontype, filter: "set", cell: (o) => <SideTag side={o.transactiontype} /> },
    { id: "product", head: "Product", size: 82, drop: 4, value: (o) => o.producttype, filter: "set", word: productWord, cell: (o) => <ProductTag p={o.producttype} /> },
    { id: "instrument", head: "Instrument", size: 156, value: instrumentKey, cell: (o, hidden) => {
      const lost = [hidden.has("expiry") ? expiryShort(o._expiry).slice(0, 6) : "", hidden.has("product") ? productWord(o.producttype) : ""].filter(Boolean).join(" · ");
      return <><Name row={o} />{lost && <span className="text-[11px] text-muted">{lost}</span>}</>;
    } },
    { id: "expiry", head: "Expiry", size: 74, drop: 3, align: "right", value: (o) => (o._expiry ? expiryKey(o._expiry) : 0), cell: (o) => <span className="text-muted">{expiryShort(o._expiry) || "-"}</span> },
    { id: "qty", head: "Filled / Qty", size: 108, align: "right", value: (o) => num(o.quantity), filter: "range",
      cell: (o) => (
      <span className="inline-grid" style={{ gridTemplateColumns: `${digits.current}ch auto ${digits.current}ch` }}><span className="text-right">{units(num(o.filledshares))}</span><span className="px-[3px] text-muted">/</span><span className="text-left text-muted">{units(num(o.quantity))}</span></span>
    ) },
    { id: "ltp", head: "LTP", size: 92, drop: 2, align: "right", cell: (o) => <Ltp o={o} /> },
    { id: "type", head: "Type", size: 76, drop: 5, gap: true, value: (o) => KIND[o.ordertype] ?? o.ordertype, filter: "set", cell: (o) => <span className="text-ink2">{KIND[o.ordertype] ?? o.ordertype}</span> },
    { id: "price", head: "Price", size: 84, align: "right", value: (o) => num(o.price), cell: (o) => (o._app_only ? <span className="text-muted">in Angel One</span> : num(o.price) > 0 ? dash(o.price) : dashCell) },
    { id: "trigger", head: "Trigger", size: 80, align: "right", value: (o) => num(o.triggerprice), cell: (o) => (num(o.triggerprice) > 0 ? dash(o.triggerprice) : dashCell) },
    { id: "avg", head: "Avg. fill", size: 84, drop: 1, align: "right", value: (o) => num(o.averageprice), cell: (o) => (isFilled(o) && num(o.averageprice) > 0 ? dash(o.averageprice) : dashCell) },
    { id: "status", head: "Status", size: 140, gap: true, keep: true, value: (o) => o._status.toLowerCase(), filter: "set", word: (v) => v.charAt(0).toUpperCase() + v.slice(1), cell: (o) => <StatusTag o={o} /> },
    { id: "act", head: "Actions", size: 204, compact: 116, pin: true, align: "right", cell: (o) => (
      <>
        {o._open && !o._app_only && (
          <>
            <button type="button" className="act act-edit" title="Modify order" onClick={() => on.current.modify(o)}><Pencil size={13} aria-hidden /><span className="lbl">Modify</span></button>
            <button type="button" className="act act-exit" title="Cancel order" onClick={() => on.current.cancel(o)}><X size={13} aria-hidden /><span className="lbl">Cancel</span></button>
          </>
        )}
        {isFilled(o) && (unprotected(o, o._acct?.positions ?? held.current)
          ? <button type="button" className="act act-sl" title="This position is not fully protected" onClick={(e) => { e.stopPropagation(); on.current.manage(o); }}><ShieldPlus size={14} aria-hidden /><span className="lbl">Add stop loss</span></button>
          : <button type="button" className="act act-conv" title="Set a stop loss, exit or partly exit" onClick={(e) => { e.stopPropagation(); on.current.manage(o); }}><Settings2 size={14} aria-hidden /><span className="lbl">Manage</span></button>)}
      </>
    ) },
  ];
}

/** An order book. `id` names the table so each one remembers its own column widths and sort order. */
export default function OrdersTable({ id, rows, d, group = "none", on, empty }: {
  id: string; rows: Order[]; d: Density; group?: GroupBy; on: OrderHandlers; empty: string;
}) {
  const going = useGoing();
  const handlers = useRef(on);
  handlers.current = on;
  const held = useRef<Position[]>([]);
  held.current = useBook().data?.positions ?? [];
  const digits = useRef(4);
  digits.current = rows.reduce((n, o) => Math.max(n, units(num(o.quantity)).length), 4);
  const several = rows.some((o) => o._acct);
  const named = several && group !== "account" && group !== "instrument";
  const byContract = several && group === "instrument";
  const cols = useMemo(() => {
    const list = columns(handlers, held, digits);
    if (named) list.splice(1, 0, accountCol<Order>());
    return byContract ? underContract(list) : list;
  }, [named, byContract]);
  // grouped by hour, the newest order is on top
  const list = useMemo(() => (group === "hour" ? [...rows].sort((a, b) => time(b).localeCompare(time(a))) : rows), [rows, group]);
  return (
    <DataGrid id={id} rows={list} cols={cols} density={d} empty={empty}
      rowId={orderId}
      rowClass={(o) => `${dead(o) ? "closed" : o.transactiontype === "BUY" ? "leg-buy" : "leg-sell"} ${going.get(orderId(o)) === "cancel" ? "leaving" : going.get(orderId(o)) === "sending" ? "sending" : ""}`}
      rowTitle={(o) => `Click for the position and every order in it\n${o.tradingsymbol}  ·  order ${o.orderid || o.uniqueorderid || ""}${o._app_only ? "  ·  set in Angel One: see its prices and change or cancel it there" : ""}${o.updatetime ? "  ·  " + o.updatetime : ""}`}
      onRowClick={(o) => () => handlers.current.view(o)}
      subRow={(o) => (o._note ? <span className="flex items-center gap-1.5"><Flag size={13} level={/rejected/i.test(o._status) ? "danger" : "warn"} />{o._note}</span> : null)}
      groupBy={group === "none" ? undefined : (o) => (group === "account" ? o._acct?.label ?? "" : group === "instrument" ? o.tradingsymbol : group === "hour" ? hourOf(o) : group === "under" ? o._under : o._expiry ?? "")}
      groupOrder={group === "hour" ? latestFirst : undefined}
      groupHead={(key, rs) => {
        const open = rs.filter((o) => o._open).length, bad = rs.filter((o) => /rejected/i.test(o._status)).length;
        return (
          <>
            <span>{group === "hour" ? hourName(key) : group === "expiry" ? expiryShort(key) : group === "instrument" ? niceName(rs[0]) : key}{group === "account" && <span className="num ml-2 font-normal text-muted">{rs[0]._acct?.client}</span>}</span>
            <span className="font-normal text-muted">{rs.length} order{rs.length > 1 ? "s" : ""}{open > 0 && ` · ${open} open`}</span>
            {bad > 0 && <span className="inline-flex items-center gap-1 font-medium text-down"><Flag size={13} />{bad} rejected</span>}
          </>
        );
      }} />
  );
}
