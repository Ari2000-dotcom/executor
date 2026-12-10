import { useMemo, useRef, type ReactNode } from "react";
import { ArrowLeftRight, LogOut, ShieldPlus } from "lucide-react";
import { dash, expiryKey, expiryShort, niceName, posId, sgn, units, type Issue, type Position, inr } from "../api";
import { breakeven, optionOf, premiumOf } from "../premium";
import PremiumFigure from "./PremiumFigure";
import DaysLeft from "./DaysLeft";
import { useBook } from "../hooks";
import Flag from "./Flag";
import { getLtp, useLtp, useTickVersion } from "../ticks";
import { useGoing } from "../motion";
import { Px } from "./Px";
import DataGrid, { type Col } from "./DataGrid";
import { ProductTag, productWord } from "./Tags";
import type { Density } from "./density";
import type { GroupBy } from "./Filters";
import { instrumentKey, Name } from "./InstrumentCell";
import { SideTag } from "./ui";

export type PositionHandlers = { addSl: (p: Position) => void; exit: (p: Position) => void; convert: (p: Position) => void; view: (p: Position) => void };

/** Booked profit or loss plus the open quantity at the latest streamed price. */
export const livePnl = (p: Position) => {
  const l = getLtp(p.exchange, p.token) ?? p.ltp;
  return p.open && l > 0 ? p.base + p.net * l : p.pnl;
};
// change against the average price, signed so that it matches the P&L (a short gains when the price falls)
const change = (p: Position, live?: number) => (p.open && live && p.avg ? ((p.net > 0 ? live - p.avg : p.avg - live) / p.avg) * 100 : null);
const premiumValue = (p: Position) => (p.open && optionOf(p.symbol, p._strike) ? -p.net * p.avg : 0);
const beOf = (p: Position) => { const o = p.open && p.avg ? optionOf(p.symbol, p._strike) : null; return o ? breakeven(o, p.avg) : null; };
const tone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-muted");
const dashCell = <span className="text-muted">-</span>;

function coverWord(p: Position) {
  if (!p.open) return "Closed";
  const size = Math.abs(p.net), c = p.sl_qty;
  return c === size ? "Protected" : c === 0 ? "No stop loss" : c > size ? "Over-covered" : "Partly";
}

function Cover({ p }: { p: Position }) {
  if (!p.open) return dashCell;
  const word = coverWord(p);
  const kind = word === "Protected" ? "ok" : word === "Partly" ? "partly" : word === "Over-covered" ? "over" : "none";
  const oco = (p.oco_qty ?? 0) > 0;
  return (
    <span className="state" title={oco ? `Stop loss units waiting / position units. ${p.oco_qty} of them are an OCO set in Angel One; check its prices there.` : "Stop loss units waiting / position units"}>
      <span className={`chip ${kind}`}>{word}</span><span className="num text-muted">{units(p.sl_qty)} / {units(Math.abs(p.net))}</span>{oco && <span className="text-muted">OCO</span>}
    </span>
  );
}

function Ltp({ p }: { p: Position }) {
  const live = useLtp(p.exchange, p.token) ?? (p.ltp || undefined);
  return p.open ? <Px value={live} /> : dashCell;
}
function Mtm({ p }: { p: Position }) {
  const live = useLtp(p.exchange, p.token) ?? p.ltp;
  const v = p.open && live ? p.base + p.net * live : p.pnl;
  return <span className={tone(v)}>{sgn(v)}</span>;
}
function Chg({ p }: { p: Position }) {
  const c = change(p, useLtp(p.exchange, p.token) ?? (p.ltp || undefined));
  return c === null ? dashCell : <span className={tone(c)}>{c >= 0 ? "+" : "\u2212"}{Math.abs(c).toFixed(2)}%</span>;
}

type Picks = { picked: string[]; onPick: (keys: string[]) => void; issues: Issue[] };

function columns(on: { current: PositionHandlers }, extra: { current: Picks }): Col<Position>[] {
  return [
    { id: "pick", head: "Choose", size: 34,
      headCell: (shown) => <PickAll extra={extra} shown={shown} />,
      cell: (p) => <input type="checkbox" aria-label={`Choose ${p.symbol}`} title="Add this leg to the chosen total" checked={extra.current.picked.includes(posId(p))}
        onChange={() => { const { picked, onPick } = extra.current, k = posId(p); onPick(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]); }} /> },
    { id: "side", head: "Side", size: 60, value: (p) => (!p.open ? "FLAT" : p.net > 0 ? "BUY" : "SELL"), filter: "set", word: (v) => v.charAt(0) + v.slice(1).toLowerCase(),
      cell: (p) => (p.open ? <SideTag side={p.net > 0 ? "BUY" : "SELL"} /> : <span className="tag">Flat</span>) },
    { id: "product", head: "Product", size: 82, drop: 3, value: (p) => p.product, filter: "set", word: productWord, cell: (p) => <ProductTag p={p.product} /> },
    { id: "instrument", head: "Instrument", size: 168, value: instrumentKey, cell: (p, hidden) => {
      const bad = (p._acct?.issues ?? extra.current.issues).find((i) => i.symbol === p.symbol && i.level !== "info");
      const lost = [hidden.has("expiry") ? expiryShort(p._expiry).slice(0, 6) : "", hidden.has("product") ? productWord(p.product) : ""].filter(Boolean).join(" · ");
      return <><Name row={p} />{lost && <span className="text-[11px] text-muted">{lost}</span>}{bad && <Flag level={bad.level} title={`${bad.title}\n${bad.detail}`} />}</>;
    } },
    { id: "expiry", head: "Expiry", size: 112, drop: 4, align: "right", value: (p) => (p._expiry ? expiryKey(p._expiry) : 0), cell: (p) => <span className="whitespace-nowrap text-muted">{expiryShort(p._expiry) || "-"}<DaysLeft expiry={p._expiry} /></span> },
    { id: "qty", head: "Qty", size: 78, align: "right", value: (p) => p.net, filter: "range",
      cell: (p) => <span className={!p.open ? "text-muted" : p.net > 0 ? "text-buy" : "text-sell"}>{p.net > 0 ? "+" : ""}{units(p.net)}</span> },
    { id: "avg", head: "Avg", size: 96, drop: 2, align: "right", value: (p) => p.avg, cell: (p) => dash(p.avg) },
    { id: "premium", head: "Premium", size: 116, drop: 2.5, align: "right", value: premiumValue, cell: (p) => {
      if (!p.open || !p.avg || !optionOf(p.symbol, p._strike)) return dashCell;
      return <PremiumFigure value={-p.net * p.avg} title={`${p.net < 0 ? "Credit received" : "Premium paid"}: ${inr(p.avg)} × ${Math.abs(p.net)} qty`} />;
    } },
    { id: "be", head: "Breakeven", size: 94, drop: 1.5, align: "right", value: (p) => beOf(p) ?? 0, cell: (p) => { const v = beOf(p); return v === null ? dashCell : <span title="Where this leg neither makes nor loses at expiry">{inr(v)}</span>; } },
    { id: "ltp", head: "LTP", size: 86, align: "right", value: (p) => getLtp(p.exchange, p.token) ?? p.ltp, cell: (p) => <Ltp p={p} /> },
    { id: "mtm", head: "MTM", size: 156, align: "right", value: livePnl, filter: "range", cell: (p) => <Mtm p={p} /> },
    { id: "chg", head: "Chg %", size: 72, drop: 1, align: "right", value: (p) => change(p, getLtp(p.exchange, p.token) ?? p.ltp) ?? 0, cell: (p) => <Chg p={p} /> },
    { id: "sl", head: "Stop loss", size: 172, gap: true, value: coverWord, filter: "set", cell: (p) => <Cover p={p} /> },
    { id: "act", head: "Actions", size: 296, compact: 150, pin: true, align: "right", cell: (p) => p.open && (
      <>
        <button type="button" className="act act-sl" title="Stop loss" onClick={() => on.current.addSl(p)}><ShieldPlus size={14} aria-hidden /><span className="lbl">Stop loss</span></button>
        <button type="button" className="act act-conv" title="Change between Intraday and Carry forward or Delivery" onClick={() => on.current.convert(p)}><ArrowLeftRight size={14} aria-hidden /><span className="lbl">Convert</span></button>
        <button type="button" className="act act-exit" title="Exit at market" onClick={() => on.current.exit(p)}><LogOut size={14} aria-hidden /><span className="lbl">Exit</span></button>
      </>
    ) },
  ];
}

function PickAll({ extra, shown }: { extra: { current: Picks }; shown: Position[] }) {
  const { picked, onPick } = extra.current;
  const all = shown.length > 0 && shown.every((p) => picked.includes(posId(p)));
  return <input type="checkbox" aria-label="Choose every row shown" title="Choose every row shown" checked={all}
    ref={(el) => { if (el) el.indeterminate = !all && shown.some((p) => picked.includes(posId(p))); }}
    onChange={() => onPick(all ? picked.filter((k) => !shown.some((p) => posId(p) === k)) : [...new Set([...picked, ...shown.map(posId)])])} />;
}

export const accountCol = <T extends { _acct?: { label: string; client: string } }>(): Col<T> => ({
  id: "account", head: "Account", size: 118, value: (r) => r._acct?.label ?? "", filter: "set",
  cell: (r) => <span className="truncate font-medium text-bright" title={r._acct?.client}>{r._acct?.label}</span>,
});

/** Grouped by contract, the heading names the contract, so its column names the account instead. */
export const underContract = <T extends { _acct?: { label: string; client: string } }>(list: Col<T>[], mark?: (r: T) => ReactNode): Col<T>[] =>
  list.filter((c) => c.id !== "expiry").map((c) => (c.id !== "instrument" ? c : { ...accountCol<T>(), id: "instrument", size: 156, cell: (r: T) => <>{accountCol<T>().cell(r, new Set())}{mark?.(r)}</> }));

export default function PositionsTable({ id, rows, d, group = "none", on, empty, totalName = "Day total", picked, onPick }: {
  picked: string[]; onPick: (keys: string[]) => void; totalName?: string; id: string; rows: Position[]; d: Density; group?: GroupBy; on: PositionHandlers; empty: string;
}) {
  useTickVersion(); // totals follow every tick
  const going = useGoing();
  const handlers = useRef(on);
  handlers.current = on;
  const extra = useRef<Picks>({ picked, onPick, issues: [] });
  extra.current = { picked, onPick, issues: useBook().data?.issues ?? [] };
  // the heading's checkbox is part of the column list, so that list is rebuilt when the choice changes
  // across accounts, say whose each row is, unless the group heading already does
  const several = rows.some((p) => p._acct);
  const named = several && group !== "account" && group !== "instrument";
  const byContract = several && group === "instrument";
  const cols = useMemo(() => {
    const list = columns(handlers, extra);
    if (named) list.splice(1, 0, accountCol<Position>());
    return byContract ? underContract(list, (p) => {
      const bad = p._acct?.issues.find((i) => i.symbol === p.symbol && i.level !== "info");
      return bad && <Flag level={bad.level} title={`${bad.title}\n${bad.detail}`} />;
    }) : list;
  }, [picked, rows, named, byContract]);
  const sum = (rs: Position[]) => rs.reduce((s, p) => s + livePnl(p), 0);
  return (
    <DataGrid id={id} rows={rows} cols={cols} density={d} empty={empty}
      onRowClick={(p) => () => on.view(p)}
      rowId={posId}
      rowClass={(p) => `${!p.open ? "closed" : p.net > 0 ? "leg-buy" : "leg-sell"} ${going.get(posId(p)) === "exit" ? "closing" : ""}`}
      rowTitle={(p) => [p.symbol, p.buyqty > 0 ? `Bought ${p.buyqty} @ ${dash(p.buyavg)}` : "", p.sellqty > 0 ? `Sold ${p.sellqty} @ ${dash(p.sellavg)}` : ""].filter(Boolean).join("  ·  ")}
      groupBy={group === "none" ? undefined : (p) => (group === "account" ? p._acct?.label ?? "" : group === "instrument" ? p.symbol : group === "under" ? p._under : p._expiry ?? "")}
      groupHead={(key, rs) => group === "instrument" ? (
        <>
          <span>{niceName(rs[0])}<span className="ml-2 font-normal text-muted">{expiryShort(rs[0]._expiry)}</span></span>
          <span className="font-normal text-muted">{new Set(rs.map((p) => p._acct?.id)).size} account{new Set(rs.map((p) => p._acct?.id)).size > 1 ? "s" : ""}</span>
          <span className="font-normal text-muted">net <b className="num text-bright">{units(rs.reduce((n, p) => n + p.net, 0))}</b></span>
          <span className={`num money ${tone(sum(rs))}`}>{sgn(sum(rs))}</span>
        </>
      ) : <>{group === "expiry" ? expiryShort(key) : key}{group === "account" && <span className="num ml-2 font-normal text-muted">{rs[0]._acct?.client}</span>}<span className="ml-3 font-normal text-muted">{rs.filter((p) => p.open).length} open</span><span className={`num money ml-4 ${tone(sum(rs))}`}>{sgn(sum(rs))}</span></>}
      footer={(rs) => ({
        instrument: <span title="Adds up the rows shown here">{totalName}</span>,
        qty: <span className="font-normal text-muted">{rs.filter((p) => p.open).length} open</span>,
        mtm: <span className={tone(sum(rs))}>{sgn(sum(rs))}</span>,
        premium: premiumOf(rs).count > 0 ? <PremiumFigure value={premiumOf(rs).net} title="Net of premium received and paid" /> : null,
      })} />
  );
}
