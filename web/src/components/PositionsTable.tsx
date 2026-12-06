import { Fragment, useMemo } from "react";
import { dash, expiryShort, niceName, PRODUCT, sgn, type Position } from "../api";
import { getLtp, useLtp } from "../ticks";
import { Empty } from "./ui";
import { Px } from "./Px";
import type { Density } from "./density";
import { groupRows, type GroupBy } from "./Filters";
import { InstrumentCell } from "./InstrumentCell";

export type PositionHandlers = { addSl: (p: Position) => void; exit: (p: Position) => void };

/** Booked profit or loss plus the open quantity at the latest streamed price. */
export const livePnl = (p: Position) => {
  const l = getLtp(p.exchange, p.token) ?? p.ltp;
  return p.open && l > 0 ? p.base + p.net * l : p.pnl;
};

function Cover({ p, roomy, short }: { p: Position; roomy: boolean; short: boolean }) {
  if (!p.open) return <span className="text-muted">-</span>;
  const size = Math.abs(p.net), c = p.sl_qty;
  const tone = c === size ? "text-up" : c > size ? "text-down" : "text-warn-ink";
  const label = c === size ? "Protected" : c === 0 ? "No stop loss" : c > size ? "Over-covered" : "Partly covered";
  if (short) return <span className={`num ${tone}`} title={`${label}: stop loss units waiting / position units`}>{c}/{size}</span>;
  return roomy
    ? <div title="Stop loss units waiting / position units"><div className={tone}>{label}</div><div className="num text-xs text-muted">{c} / {size}</div></div>
    : <span className={tone} title="Stop loss units waiting / position units">{label} <span className="num text-xs text-muted">{c}/{size}</span></span>;
}

function Row({ p, d, tier, on }: { p: Position; d: Density; tier: number; on: PositionHandlers }) {
  const roomy = d === "roomy";
  const live = useLtp(p.exchange, p.token) ?? (p.ltp || undefined);
  const pnl = p.open && live ? p.base + p.net * live : p.pnl;
  const cost = p.avg * Math.abs(p.net);
  const pct = p.open && cost ? (pnl / cost) * 100 : 0;
  const narrow = tier >= 1, tiny = tier >= 2;
  const sub = tiny ? expiryShort(p._expiry) : [expiryShort(p._expiry), (PRODUCT[p.product] ?? p.product).replace("Carry forward", "Carry fwd")].filter(Boolean).join("  ·  ");
  const trade = [p.buyqty > 0 ? `Bought ${p.buyqty} @ ${dash(p.buyavg)}` : "", p.sellqty > 0 ? `Sold ${p.sellqty} @ ${dash(p.sellavg)}` : ""].filter(Boolean).join("  ·  ");
  return (
    <tr title={`${p.symbol}${trade ? "  ·  " + trade : ""}`}>
      {tier < 1 && <td>{p.open ? <span className={`inline-block min-w-[54px] rounded-[4px] px-2 py-[3px] text-center text-xs ${p.net > 0 ? "bg-up/14 text-up" : "bg-down/14 text-down"}`}>{p.net > 0 ? "LONG" : "SHORT"}</span> : <span className="text-xs text-muted">Closed</span>}</td>}
      <td><InstrumentCell name={niceName(p)} sub={[sub, tiny ? "" : trade].filter(Boolean).join("  ·  ")} roomy={roomy} dim={!p.open} maxW={tier === 0 ? 380 : tier === 1 ? 300 : 230} /></td>
      <td className={`r ${tier >= 1 && p.open ? (p.net > 0 ? "text-up" : "text-down") : "text-bright"}`} title={p.open ? (p.net > 0 ? "Long" : "Short") : "Closed"}>{p.net}{tiny && p.open && <span className="ml-1.5 text-xs text-muted">@ {dash(p.avg)}</span>}</td>
      {!tiny && <td className="r dim">{dash(p.avg)}</td>}
      <td className="r">{p.open ? <Px value={live} className="text-bright" /> : <span className="text-muted">-</span>}</td>
      <td className={`r ${pnl >= 0 ? "text-up" : "text-down"}`} style={{ fontWeight: 500 }}>{sgn(pnl)}</td>
      {!narrow && <td className={`r ${pnl >= 0 ? "text-up" : "text-down"}`}>{p.open && cost ? `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` : ""}</td>}
      <td className={narrow ? "r" : ""}><Cover p={p} roomy={roomy} short={narrow} /></td>
      <td className="r">{p.open && <><button className="mini" onClick={() => on.addSl(p)}>{tier >= 1 ? "SL" : "Add stop loss"}</button><button className="mini mini-down" onClick={() => on.exit(p)}>Exit</button></>}</td>
    </tr>
  );
}

export default function PositionsTable({ rows, d, width, group = "none", on, empty }: {
  rows: Position[]; d: Density; width: number; group?: GroupBy; on: PositionHandlers; empty: string;
}) {
  const groups = useMemo(() => groupRows(rows, group, (p) => (group === "under" ? p._under : p._expiry ?? "")), [rows, group]);
  // 0 wide, 1 medium (no % column), 2 narrow (average price joins the position cell)
  const tier = width === 0 || width >= 1100 ? 0 : width >= 880 ? 1 : 2;
  const cols = 9 - (tier >= 1 ? 2 : 0) - (tier >= 2 ? 1 : 0);
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <table className="bt" data-d={d}>
      <thead><tr>
        {tier < 1 && <th className="l">Side</th>}<th className="l">Instrument</th><th className="r">Position</th>{tier < 2 && <th className="r">Avg</th>}<th className="r">Last</th>
        <th className="r">P&amp;L</th>{tier < 1 && <th className="r">%</th>}<th className={tier >= 1 ? "r" : "l"}>Stop loss</th><th />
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
      </tbody>
    </table>
  );
}
