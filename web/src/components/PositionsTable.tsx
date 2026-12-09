import { Fragment, useMemo } from "react";
import { dash, expiryShort, sgn, type Position } from "../api";
import { getLtp, useLtp, useTickVersion } from "../ticks";
import { Empty } from "./ui";
import { Px } from "./Px";
import { ProductTag } from "./Tags";
import type { Density } from "./density";
import { groupRows, type GroupBy } from "./Filters";
import { InstrumentCell } from "./InstrumentCell";

export type PositionHandlers = { addSl: (p: Position) => void; exit: (p: Position) => void; convert: (p: Position) => void };

/** Booked profit or loss plus the open quantity at the latest streamed price. */
export const livePnl = (p: Position) => {
  const l = getLtp(p.exchange, p.token) ?? p.ltp;
  return p.open && l > 0 ? p.base + p.net * l : p.pnl;
};

function Cover({ p, label }: { p: Position; label: boolean }) {
  if (!p.open) return <span className="text-muted">-</span>;
  const size = Math.abs(p.net), c = p.sl_qty;
  const tone = c === size ? "text-up" : c > size ? "text-down" : "text-warn-ink";
  const word = c === size ? "Protected" : c === 0 ? "No stop loss" : c > size ? "Over-covered" : "Partly";
  const oco = (p.oco_qty ?? 0) > 0;
  return <span className={tone} title={oco ? `Stop loss units waiting / position units. ${p.oco_qty} of them are an OCO set in Angel One; check its prices there.` : "Stop loss units waiting / position units"}>
    {label && <>{word} </>}<span className="num text-xs">{c}/{size}</span>{oco && <span className="ml-1 text-[10px] text-muted">OCO</span>}</span>;
}

function Row({ p, d, tier, on }: { p: Position; d: Density; tier: number; on: PositionHandlers }) {
  const live = useLtp(p.exchange, p.token) ?? (p.ltp || undefined);
  const pnl = p.open && live ? p.base + p.net * live : p.pnl;
  // change against the average price, signed so that it matches the P&L (a short gains when the price falls)
  const chg = p.open && live && p.avg ? ((p.net > 0 ? live - p.avg : p.avg - live) / p.avg) * 100 : null;
  const trade = [p.buyqty > 0 ? `Bought ${p.buyqty} @ ${dash(p.buyavg)}` : "", p.sellqty > 0 ? `Sold ${p.sellqty} @ ${dash(p.sellavg)}` : ""].filter(Boolean).join("  ·  ");
  const sub = [expiryShort(p._expiry), tier >= 1 ? "" : p.exchange].filter(Boolean).join("  ");
  return (
    <tr className={p.open ? "" : "closed"} title={`${p.symbol}${trade ? "  ·  " + trade : ""}`}>
      {tier < 2 && <td><ProductTag p={p.product} /></td>}
      <td><InstrumentCell row={p} sub={sub} dim={!p.open} lead={tier >= 2 ? <ProductTag p={p.product} /> : undefined} /></td>
      <td className={`r ${p.open ? "text-bright" : "text-muted"}`}>{p.net}</td>
      {tier < 2 && <td className="r dim">{dash(p.avg)}</td>}
      <td className="r">{p.open ? <Px value={live} className="text-bright" /> : <span className="text-muted">-</span>}</td>
      <td className={`r ${p.open || pnl ? (pnl >= 0 ? "text-up" : "text-down") : "text-muted"}`}>{sgn(pnl)}</td>
      {tier < 1 && <td className={`r ${chg === null ? "" : chg >= 0 ? "text-up" : "text-down"}`}>{chg === null ? "" : `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`}</td>}
      <td className="r"><Cover p={p} label={tier === 0} /></td>
      <td className="act">{p.open && <span className="acts"><button className="mini" onClick={() => on.addSl(p)}>{tier >= 1 ? "SL" : "Stop loss"}</button><button className="mini" title="Change between Intraday and Carry forward or Delivery" onClick={() => on.convert(p)}>{tier >= 1 ? "Conv." : "Convert"}</button><button className="mini mini-down" onClick={() => on.exit(p)}>Exit</button></span>}</td>
    </tr>
  );
}

export default function PositionsTable({ rows, d, width, group = "none", on, empty }: {
  rows: Position[]; d: Density; width: number; group?: GroupBy; on: PositionHandlers; empty: string;
}) {
  useTickVersion(); // the total follows every tick
  const groups = useMemo(() => groupRows(rows, group, (p) => (group === "under" ? p._under : p._expiry ?? "")), [rows, group]);
  // 0 wide, 1 medium (no Chg.), 2 narrow (no Product and no Avg. columns: the product tag moves into the name cell)
  const tier = width === 0 || width >= 1020 ? 0 : width >= 900 ? 1 : 2;
  // columns before P&L: Product, Instrument, Qty., Avg., LTP (wide) or Instrument, Qty., LTP (narrow)
  const before = tier < 2 ? 5 : 3;
  const cols = before + 1 + (tier < 1 ? 1 : 0) + 1 + 1; // + P&L, Chg., Stop loss, the floating buttons
  const total = rows.reduce((s, p) => s + livePnl(p), 0);
  const open = rows.filter((p) => p.open).length;
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <table className="bt fill" data-d={d}>
      <colgroup>
        {tier < 2 && <col style={{ width: 76 }} />}<col /><col style={{ width: 80 }} />{tier < 2 && <col style={{ width: 90 }} />}
        <col style={{ width: 96 }} /><col style={{ width: 112 }} />{tier < 1 && <col style={{ width: 88 }} />}<col style={{ width: tier === 0 ? 168 : 110 }} /><col style={{ width: 0 }} />
      </colgroup>
      <thead><tr>
        {tier < 2 && <th className="l">Product</th>}<th className="l">Instrument</th><th className="r">Qty.</th>{tier < 2 && <th className="r">Avg.</th>}<th className="r">LTP</th>
        <th className="r">P&amp;L</th>{tier < 1 && <th className="r">Chg.</th>}<th className="r">Stop loss</th><th className="act" />
      </tr></thead>
      <tbody>
        {groups.map((g) => {
          const sub = g.rows.reduce((s, p) => s + livePnl(p), 0);
          return (
            <Fragment key={g.label}>
              {group !== "none" && <tr className="grp"><td colSpan={cols}>{group === "expiry" ? expiryShort(g.label) : g.label}
                <span className="ml-3 text-muted">{g.rows.filter((p) => p.open).length} open</span>
                <span className={`num ml-4 ${sub >= 0 ? "text-up" : "text-down"}`}>{sgn(sub)}</span></td></tr>}
              {g.rows.map((p) => <Row key={p.key} p={p} d={d} tier={tier} on={on} />)}
            </Fragment>
          );
        })}
        <tr className="filler"><td colSpan={cols} /></tr>
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={before} className="l text-ink2">Total <span className="ml-1 text-xs text-muted">{open} open</span></td>
          <td className={`r text-[15px] ${total >= 0 ? "text-up" : "text-down"}`}>{sgn(total)}</td>
          <td colSpan={cols - before - 1} />
        </tr>
      </tfoot>
    </table>
  );
}
