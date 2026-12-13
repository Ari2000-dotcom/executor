import { createMemo, type Accessor, type JSX } from "solid-js";
import ArrowLeftRight from "lucide-solid/icons/arrow-left-right";
import LogOut from "lucide-solid/icons/log-out";
import ShieldPlus from "lucide-solid/icons/shield-plus";
import { dash, expiryKey, expiryShort, niceName, posId, sgn, units, type Issue, type Position, inr, isKotak } from "../api";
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
  return p.open && l > 0 ? p.base + p.net * l * (p.mult ?? 1) : p.pnl;
};
// change against the average price, signed so that it matches the P&L (a short gains when the price falls)
const change = (p: Position, live?: number) => (p.open && live && p.avg ? ((p.net > 0 ? live - p.avg : p.avg - live) / p.avg) * 100 : null);
const premiumValue = (p: Position) => (p.open && optionOf(p.symbol, p._strike) ? -p.net * p.avg : 0);
const beOf = (p: Position) => { const o = p.open && p.avg ? optionOf(p.symbol, p._strike) : null; return o ? breakeven(o, p.avg) : null; };
const tone = (n: number) => (n > 0 ? "text-up" : n < 0 ? "text-down" : "text-muted");
const Dash = () => <span class="text-muted">-</span>;

function coverWord(p: Position) {
  if (!p.open) return "Closed";
  const size = Math.abs(p.net), c = p.sl_qty;
  return c === size ? "Protected" : c === 0 ? "No stop loss" : c > size ? "Over-covered" : "Partly";
}

function Cover(props: { p: Position }) {
  const word = () => coverWord(props.p);
  const kind = () => (word() === "Protected" ? "ok" : word() === "Partly" ? "partly" : word() === "Over-covered" ? "over" : "none");
  const oco = () => (props.p.oco_qty ?? 0) > 0;
  return (
    <>
      {!props.p.open ? <Dash /> : (
        <span class="state" title={oco() ? `Stop loss units waiting / position units. ${props.p.oco_qty} of them are an OCO set in Angel One; check its prices there.` : "Stop loss units waiting / position units"}>
          <span class={`chip ${kind()}`}>{word()}</span><span class="num text-muted">{units(props.p.sl_qty)} / {units(Math.abs(props.p.net))}</span>{oco() && <span class="text-muted">OCO</span>}
        </span>
      )}
    </>
  );
}

const useLive = (p: () => Position) => {
  const tick = useLtp(() => p().exchange, () => p().token);
  return () => tick() ?? (p().ltp || undefined);
};

function Ltp(props: { p: Position }) {
  const live = useLive(() => props.p);
  return <>{props.p.open ? <Px value={live()} /> : <Dash />}</>;
}
function Mtm(props: { p: Position }) {
  const live = useLive(() => props.p);
  const v = () => (props.p.open && live() ? props.p.base + props.p.net * live()! * (props.p.mult ?? 1) : props.p.pnl);
  return <span class={tone(v())}>{sgn(v())}</span>;
}
function Chg(props: { p: Position }) {
  const live = useLive(() => props.p);
  const c = () => change(props.p, live());
  return <>{c() === null ? <Dash /> : <span class={tone(c()!)}>{c()! >= 0 ? "+" : "−"}{Math.abs(c()!).toFixed(2)}%</span>}</>;
}

type Picks = { picked: () => string[]; onPick: (keys: string[]) => void; issues: () => Issue[] };

function columns(on: () => PositionHandlers, extra: Picks): Col<Position>[] {
  return [
    { id: "pick", head: "Choose", size: 34,
      headCell: (shown) => <PickAll extra={extra} shown={shown()} />,
      cell: (p) => <input type="checkbox" aria-label={`Choose ${p().symbol}`} title="Add this leg to the chosen total" checked={extra.picked().includes(posId(p()))}
        onChange={() => { const picked = extra.picked(), k = posId(p()); extra.onPick(picked.includes(k) ? picked.filter((x) => x !== k) : [...picked, k]); }} /> },
    { id: "side", head: "Side", size: 60, value: (p) => (!p.open ? "FLAT" : p.net > 0 ? "BUY" : "SELL"), filter: "set", word: (v) => v.charAt(0) + v.slice(1).toLowerCase(),
      cell: (p) => <>{p().open ? <SideTag side={p().net > 0 ? "BUY" : "SELL"} /> : <span class="tag">Flat</span>}</> },
    { id: "product", head: "Product", size: 82, drop: 3, value: (p) => p.product, filter: "set", word: productWord, cell: (p) => <ProductTag p={p().product} /> },
    { id: "instrument", head: "Instrument", size: 168, value: instrumentKey, cell: (p, hidden) => {
      const bad = createMemo(() => (p()._acct?.issues ?? extra.issues()).find((i) => i.symbol === p().symbol && i.level !== "info"));
      const lost = () => [hidden().has("expiry") ? expiryShort(p()._expiry).slice(0, 6) : "", hidden().has("product") ? productWord(p().product) : ""].filter(Boolean).join(" · ");
      return <><Name row={p()} />{lost() && <span class="text-[11px] text-muted">{lost()}</span>}{bad() && <Flag level={bad()!.level} title={`${bad()!.title}\n${bad()!.detail}`} />}</>;
    } },
    { id: "expiry", head: "Expiry", size: 112, drop: 4, align: "right", value: (p) => (p._expiry ? expiryKey(p._expiry) : 0), cell: (p) => <span class="whitespace-nowrap text-muted">{expiryShort(p()._expiry) || "-"}<DaysLeft expiry={p()._expiry} /></span> },
    { id: "qty", head: "Qty", size: 78, align: "right", value: (p) => p.net, filter: "range",
      cell: (p) => <span class={!p().open ? "text-muted" : p().net > 0 ? "text-buy" : "text-sell"}>{p().net > 0 ? "+" : ""}{units(p().net)}</span> },
    { id: "avg", head: "Avg", size: 96, drop: 2, align: "right", value: (p) => p.avg, cell: (p) => <>{dash(p().avg)}</> },
    { id: "premium", head: "Premium", size: 116, drop: 2.5, align: "right", value: premiumValue, cell: (p) => (
      <>{!p().open || !p().avg || !optionOf(p().symbol, p()._strike) ? <Dash /> : <PremiumFigure value={-p().net * p().avg} title={`${p().net < 0 ? "Credit received" : "Premium paid"}: ${inr(p().avg)} × ${Math.abs(p().net)} qty`} />}</>
    ) },
    { id: "be", head: "Breakeven", size: 94, drop: 1.5, align: "right", value: (p) => beOf(p) ?? 0, cell: (p) => <>{beOf(p()) === null ? <Dash /> : <span title="Where this leg neither makes nor loses at expiry">{inr(beOf(p())!)}</span>}</> },
    { id: "ltp", head: "LTP", size: 86, align: "right", value: (p) => getLtp(p.exchange, p.token) ?? p.ltp, cell: (p) => <Ltp p={p()} /> },
    { id: "mtm", head: "MTM", size: 124, align: "right", value: livePnl, filter: "range", cell: (p) => <Mtm p={p()} /> },
    { id: "chg", head: "Chg %", size: 72, drop: 1, align: "right", value: (p) => change(p, getLtp(p.exchange, p.token) ?? p.ltp) ?? 0, cell: (p) => <Chg p={p()} /> },
    { id: "sl", head: "Stop loss", size: 152, gap: true, value: coverWord, filter: "set", cell: (p) => <Cover p={p()} /> },
    { id: "act", head: "Actions", size: 296, compact: 150, pin: true, align: "right", cell: (p) => (
      <>
        {p().open && (
          <>
            <button type="button" class="act act-sl" title="Stop loss" onClick={() => on().addSl(p())}><ShieldPlus size={14} /><span class="lbl">Stop loss</span></button>
            {!isKotak && <button type="button" class="act act-conv" title="Change between Intraday and Carry forward or Delivery" onClick={() => on().convert(p())}><ArrowLeftRight size={14} /><span class="lbl">Convert</span></button>}
            <button type="button" class="act act-exit" title="Exit at market" onClick={() => on().exit(p())}><LogOut size={14} /><span class="lbl">Exit</span></button>
          </>
        )}
      </>
    ) },
  ];
}

/** The short form: what it is, how much is bought or sold and still open, and the profit or loss. */
function brief(list: Col<Position>[]): Col<Position>[] {
  const col = (id: string) => list.find((c) => c.id === id)!;
  const open = (side: 1 | -1) => (p: Position) => (p.open ? Math.max(0, side * p.net) : 0);
  const qty = (id: string, head: string, side: 1 | -1): Col<Position> => ({
    id, head, size: 74, align: "right", value: open(side),
    cell: (p) => <>{open(side)(p()) ? <span class={side > 0 ? "text-buy" : "text-sell"}>{units(side * open(side)(p()))}</span> : <Dash />}</>,
  });
  const name = col("instrument");
  return [
    // with no expiry column of its own, the name carries the expiry
    { ...name, size: 170, cell: (p) => name.cell(p, () => new Set(["expiry"])) },
    qty("buyqty", "Buy qty", 1),
    qty("sellqty", "Sell qty", -1),
    { ...col("mtm"), head: "P&L", size: 104, filter: undefined },
  ];
}

function PickAll(props: { extra: Picks; shown: Position[] }) {
  const all = () => props.shown.length > 0 && props.shown.every((p) => props.extra.picked().includes(posId(p)));
  const some = () => !all() && props.shown.some((p) => props.extra.picked().includes(posId(p)));
  const toggle = () => {
    const picked = props.extra.picked(), shown = props.shown;
    props.extra.onPick(all() ? picked.filter((k) => !shown.some((p) => posId(p) === k)) : [...new Set([...picked, ...shown.map(posId)])]);
  };
  return <input type="checkbox" aria-label="Choose every row shown" title="Choose every row shown" checked={all()} prop:indeterminate={some()} onChange={toggle} />;
}

export const accountCol = <T extends { _acct?: { label: string; client: string } }>(): Col<T> => ({
  id: "account", head: "Account", size: 118, value: (r) => r._acct?.label ?? "", filter: "set",
  cell: (r) => <span class="truncate font-medium text-bright" title={r()._acct?.client}>{r()._acct?.label}</span>,
});

/** Grouped by contract, the heading names the contract, so its column names the account instead. */
export const underContract = <T extends { _acct?: { label: string; client: string } }>(list: Col<T>[], mark?: (r: Accessor<T>) => JSX.Element): Col<T>[] =>
  list.filter((c) => c.id !== "expiry").map((c) => (c.id !== "instrument" ? c : { ...accountCol<T>(), id: "instrument", size: 156, cell: (r, hidden) => <>{accountCol<T>().cell(r, hidden)}{mark?.(r)}</> }));

export default function PositionsTable(props: {
  /** only instrument, buy quantity, sell quantity and P&L */
  brief?: boolean;
  picked: string[]; onPick: (keys: string[]) => void; totalName?: string; id: string; rows: Position[]; d: Density; group?: GroupBy; on: PositionHandlers; empty: string;
}) {
  const ticks = useTickVersion(); // totals follow every tick
  const going = useGoing();
  const book = useBook();
  const group = () => props.group ?? "none";
  // across accounts, say whose each row is, unless the group heading already does
  const several = createMemo(() => props.rows.some((p) => p._acct));
  const named = createMemo(() => several() && group() !== "account" && group() !== "instrument");
  const byContract = createMemo(() => several() && group() === "instrument");
  const cols = createMemo(() => {
    const list = columns(() => props.on, { picked: () => props.picked, onPick: (k) => props.onPick(k), issues: () => book.data?.issues ?? [] });
    if (props.brief) return brief(list);
    if (named()) list.splice(1, 0, accountCol<Position>());
    return byContract() ? underContract(list, (p) => {
      const bad = createMemo(() => p()._acct?.issues.find((i) => i.symbol === p().symbol && i.level !== "info"));
      return <>{bad() && <Flag level={bad()!.level} title={`${bad()!.title}\n${bad()!.detail}`} />}</>;
    }) : list;
  });
  const sum = (rs: Position[]) => { ticks(); return rs.reduce((s, p) => s + livePnl(p), 0); };
  const groupBy = createMemo(() => {
    const g = group();
    return g === "none" ? undefined : (p: Position) => (g === "account" ? p._acct?.label ?? "" : g === "instrument" ? p.symbol : g === "under" ? p._under : p._expiry ?? "");
  });
  const Money = (p: { rows: Position[]; class?: string }) => {
    const v = createMemo(() => sum(p.rows));
    return <span class={`${p.class ?? ""} ${tone(v())}`}>{sgn(v())}</span>;
  };
  return (
    <DataGrid id={props.id} rows={props.rows} cols={cols()} density={props.d} empty={props.empty}
      onRowClick={(p) => () => props.on.view(p)}
      rowId={posId}
      rowClass={(p) => `${!p.open ? "closed" : p.net > 0 ? "leg-buy" : "leg-sell"} ${going().get(posId(p)) === "exit" ? "closing" : ""}`}
      rowTitle={(p) => [p.symbol, p.buyqty > 0 ? `Bought ${p.buyqty} @ ${dash(p.buyavg)}` : "", p.sellqty > 0 ? `Sold ${p.sellqty} @ ${dash(p.sellavg)}` : ""].filter(Boolean).join("  ·  ")}
      groupBy={groupBy()}
      groupHead={(key, rs) => {
        const accounts = () => new Set(rs().map((p) => p._acct?.id)).size;
        return (
          <>
            {group() === "instrument" ? (
              <>
                <span>{niceName(rs()[0])}<span class="ml-2 font-normal text-muted">{expiryShort(rs()[0]._expiry)}</span></span>
                <span class="font-normal text-muted">{accounts()} account{accounts() > 1 ? "s" : ""}</span>
                <span class="font-normal text-muted">net <b class="num text-bright">{units(rs().reduce((n, p) => n + p.net, 0))}</b></span>
                <Money rows={rs()} class="num money" />
              </>
            ) : (
              <>{group() === "expiry" ? expiryShort(key) : key}{group() === "account" && <span class="num ml-2 font-normal text-muted">{rs()[0]._acct?.client}</span>}<span class="ml-3 font-normal text-muted">{rs().filter((p) => p.open).length} open</span><Money rows={rs()} class="num money ml-4" /></>
            )}
          </>
        );
      }}
      footer={{
        instrument: () => <span title="Adds up the rows shown here">{props.totalName ?? "Day total"}</span>,
        qty: (rs) => <span class="font-normal text-muted">{rs().filter((p) => p.open).length} open</span>,
        mtm: (rs) => <Money rows={rs()} />,
        premium: (rs) => <>{premiumOf(rs()).count > 0 ? <PremiumFigure value={premiumOf(rs()).net} title="Net of premium received and paid" /> : null}</>,
      }} />
  );
}
