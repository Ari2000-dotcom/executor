import { Fragment, useEffect, useMemo, useState } from "react";
import { api, asError, dash, expiryShort, inr, niceName, PRODUCT, sgn, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { getLtp, useLtp, useTickVersion } from "../ticks";
import { Empty } from "../components/ui";
import { Px } from "../components/Px";
import { ConfirmDialog, StopLossDialog } from "../components/Dialogs";
import { Checks, FilterBar, GroupToggle, groupRows, matches, useFilters, type GroupBy } from "../components/Filters";

/** Booked profit or loss plus the open quantity at the latest streamed price. */
const livePnl = (p: Position) => {
  const l = getLtp(p.exchange, p.token) ?? p.ltp;
  return p.open && l > 0 ? p.base + p.net * l : p.pnl;
};

function Cover({ p }: { p: Position }) {
  if (!p.open) return <span className="text-muted">-</span>;
  const size = Math.abs(p.net), c = p.sl_qty;
  const tone = c === size ? "text-up" : c > size ? "text-down" : "text-warn-ink";
  const label = c === size ? "Protected" : c === 0 ? "No stop loss" : c > size ? "Over-covered" : "Partly covered";
  return <div title="Stop loss units waiting / position units"><div className={tone}>{label}</div><div className="num text-xs text-muted">{c} / {size}</div></div>;
}

function Row({ p, onSl, onExit }: { p: Position; onSl: () => void; onExit: () => void }) {
  const live = useLtp(p.exchange, p.token) ?? (p.ltp || undefined);
  const pnl = p.open && live ? p.base + p.net * live : p.pnl;
  const cost = p.avg * Math.abs(p.net);
  const pct = p.open && cost ? (pnl / cost) * 100 : 0;
  return (
    <tr className={p.open ? "" : "closed"} title={p.symbol}>
      <td>{p.open ? <span className={`inline-block min-w-[58px] rounded-[4px] px-2 py-1 text-center text-xs ${p.net > 0 ? "bg-up/14 text-up" : "bg-down/14 text-down"}`}>{p.net > 0 ? "LONG" : "SHORT"}</span> : <span className="text-xs text-muted">Closed</span>}</td>
      <td style={{ minWidth: 280 }}>
        <div className={p.open ? "text-bright" : "text-ink2"} style={{ fontWeight: 500 }}>{niceName(p)}</div>
        <div className="text-xs text-muted">
          {[expiryShort(p._expiry), PRODUCT[p.product] ?? p.product].filter(Boolean).join("  ·  ")}
          {p.buyqty > 0 && <span>  ·  Bought {p.buyqty} @ {dash(p.buyavg)}</span>}
          {p.sellqty > 0 && <span>  ·  Sold {p.sellqty} @ {dash(p.sellavg)}</span>}
        </div>
      </td>
      <td className="r text-bright">{p.net}</td>
      <td className="r dim">{dash(p.avg)}</td>
      <td className="r">{p.open ? <Px value={live} className="text-bright" /> : <span className="text-muted">-</span>}</td>
      <td className={`r ${pnl >= 0 ? "text-up" : "text-down"}`} style={{ fontWeight: 500 }}>{sgn(pnl)}</td>
      <td className={`r ${pnl >= 0 ? "text-up" : "text-down"}`}>{p.open && cost ? `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` : ""}</td>
      <td><Cover p={p} /></td>
      <td className="r">{p.open && <><button className="mini" onClick={onSl}>Add stop loss</button><button className="mini mini-down" onClick={onExit}>Exit</button></>}</td>
    </tr>
  );
}

export default function PositionsPage() {
  const { loggedIn, fail, good, refresh } = useApp();
  const q = useBook();
  useTickVersion(); // redraw on every tick: totals and subtotals follow the live price
  const [sl, setSl] = useState<Position | null>(null);
  const [exit, setExit] = useState<Position | "all" | null>(null);
  const [f, set, reset] = useFilters();
  const [group, setGroup] = useState<GroupBy>("under");
  const [onlyOpen, setOnlyOpen] = useState(false);
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const all = q.data?.positions ?? [];
  const facts = (p: Position) => ({ under: p._under, expiry: p._expiry, opt: p._opt, product: p.product, side: p.net > 0 ? "BUY" : p.net < 0 ? "SELL" : "", text: p.symbol });
  const rows = useMemo(() => all.filter((p) => (!onlyOpen || p.open) && matches(f, facts(p))), [all, f, onlyOpen]); // eslint-disable-line
  const groups = useMemo(() => groupRows(rows, group, (p) => (group === "under" ? p._under : p._expiry ?? "")), [rows, group]);
  const open = all.filter((p) => p.open);
  const total = all.reduce((s, p) => s + livePnl(p), 0);
  const shown = rows.reduce((s, p) => s + livePnl(p), 0);

  const doExit = async (key: string) => {
    try {
      const d = await api.exit(key); const b = d.results.find((r) => !r.ok);
      if (b) fail(b.error); else good(d.results.length ? "Exit orders sent" : "Nothing to exit", d.results.length ? `${d.results.length} market order(s) sent to close your positions.` : "There are no open positions.");
      refresh();
    } catch (e) { fail(asError(e)); }
  };

  return (
    <div className="page mx-auto flex h-full max-w-[1800px] flex-col gap-3 px-6 pb-4 pt-5">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <h1 className="text-[20px] text-bright" style={{ letterSpacing: "-0.01em" }}>Positions</h1>
        <div><div className="text-xs text-muted">Total P&amp;L today</div><div className={`num text-[24px] leading-tight ${total >= 0 ? "text-up" : "text-down"}`}>{all.length ? sgn(total) : "-"}</div></div>
        <div><div className="text-xs text-muted">Open</div><div className="num text-[18px] leading-tight text-bright">{open.length}</div></div>
        <div><div className="text-xs text-muted">Closed</div><div className="num text-[18px] leading-tight text-bright">{all.length - open.length}</div></div>
        {rows.length !== all.length && <div><div className="text-xs text-muted">Shown P&amp;L</div><div className={`num text-[18px] leading-tight ${shown >= 0 ? "text-up" : "text-down"}`}>{sgn(shown)}</div></div>}
        <div className="flex-1" />
        <button className="btn-ghost !py-1.5" disabled={!open.length} onClick={() => setExit("all")}>Exit all positions</button>
      </div>
      {q.data && <Checks issues={q.data.issues} compact />}
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setOnlyOpen((x) => !x)} className={`h-8 rounded-full border px-3.5 text-[13px] ${onlyOpen ? "border-accent-press bg-accent-press text-white" : "border-line-input text-muted hover:bg-panel2"}`}>Open only</button>
        <FilterBar rows={all.map(facts)} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-line bg-panel">
        {!loggedIn ? <Empty>Log in to see positions.</Empty> : q.isLoading ? <Empty>Loading...</Empty> : !rows.length ? <Empty>No positions match.</Empty> : (
          <table className="bt">
            <thead><tr>
              <th className="l">Side</th><th className="l">Instrument</th><th className="r">Position</th><th className="r">Avg price</th>
              <th className="r">Last price</th><th className="r">P&amp;L</th><th className="r">P&amp;L %</th><th className="l">Stop loss</th><th />
            </tr></thead>
            <tbody>
              {groups.map((g) => {
                const sub = g.rows.reduce((s, p) => s + livePnl(p), 0);
                return (
                  <Fragment key={g.label}>
                    {group !== "none" && <tr className="grp"><td colSpan={9}>{group === "expiry" ? expiryShort(g.label) : g.label}
                      <span className="ml-3 text-muted">{g.rows.filter((p) => p.open).length} open</span>
                      <span className={`num ml-4 ${sub >= 0 ? "text-up" : "text-down"}`}>{sgn(sub)}</span></td></tr>}
                    {g.rows.map((p) => <Row key={p.key} p={p} onSl={() => setSl(p)} onExit={() => setExit(p)} />)}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {sl && <StopLossDialog pos={sl} onClose={() => setSl(null)} />}
      {exit && (
        <ConfirmDialog title={exit === "all" ? "Exit all positions" : `Exit ${exit.symbol}`} action="Exit with market orders" onClose={() => setExit(null)}
          onYes={() => doExit(exit === "all" ? "" : exit.key)}
          body={exit === "all"
            ? "Every open position is closed with a market order. Orders still waiting, such as stop losses, are cancelled first.\n\nThis goes straight to the exchange."
            : `${exit.net > 0 ? "SELL" : "BUY"} ${Math.abs(exit.net)} units at market to close the position.\nOrders still waiting on this instrument, such as a stop loss, are cancelled first.\n\nThis goes straight to the exchange.`} />
      )}
    </div>
  );
}
void inr;
