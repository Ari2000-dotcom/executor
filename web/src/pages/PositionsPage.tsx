import { useEffect, useMemo, useState } from "react";
import { sgn, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useTickVersion } from "../ticks";
import { useOrderActions } from "../components/OrderActions";
import PositionsTable, { livePnl } from "../components/PositionsTable";
import { DensityControl, pickDensity, useBox, usePref } from "../components/density";
import { ChecksStrip, FilterBar, GroupToggle, groupRows, matches, useFilters, type GroupBy } from "../components/Filters";
import { Empty } from "../components/ui";

export default function PositionsPage() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  useTickVersion(); // redraw on every tick: totals and subtotals follow the live price
  const [f, set, reset] = useFilters();
  const [group, setGroup] = useState<GroupBy>("under");
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [pref, setPref] = usePref("ex-density");
  const [box, size] = useBox<HTMLDivElement>();
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const all = q.data?.positions ?? [];
  const acts = useOrderActions(all);
  const facts = (p: Position) => ({ under: p._under, expiry: p._expiry, opt: p._opt, product: p.product, side: p.net > 0 ? "BUY" : p.net < 0 ? "SELL" : "", text: p.symbol });
  const rows = useMemo(() => all.filter((p) => (!onlyOpen || p.open) && matches(f, facts(p))), [all, f, onlyOpen]); // eslint-disable-line
  const open = all.filter((p) => p.open);
  const total = all.reduce((s, p) => s + livePnl(p), 0);
  const shown = rows.reduce((s, p) => s + livePnl(p), 0);
  const nGroups = group === "none" ? 0 : groupRows(rows, group, (p) => (group === "under" ? p._under : p._expiry ?? "")).length;
  const d = pickDensity(pref, size.h, rows.length, nGroups);

  return (
    <div className="page mx-auto flex h-full max-w-[2000px] flex-col gap-2.5 px-5 pb-3 pt-3.5">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <h1 className="text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>Positions</h1>
        <div className="flex items-baseline gap-2"><span className="text-xs text-muted">Total P&amp;L today</span>
          <span className={`num text-[22px] ${total >= 0 ? "text-up" : "text-down"}`}>{all.length ? sgn(total) : "-"}</span></div>
        <span className="num text-xs text-muted"><span className="text-bright">{open.length}</span> open, <span className="text-bright">{all.length - open.length}</span> closed</span>
        {rows.length !== all.length && <span className="num text-xs text-muted">shown <span className={shown >= 0 ? "text-up" : "text-down"}>{sgn(shown)}</span></span>}
        {q.data && <ChecksStrip issues={q.data.issues} />}
        <div className="flex-1" />
        <DensityControl value={pref} onChange={setPref} />
        <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!open.length} onClick={acts.askExitAll}>Exit all positions</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setOnlyOpen((x) => !x)} className={`h-8 rounded-full border px-3.5 text-[13px] ${onlyOpen ? "border-accent-press bg-accent-press text-white" : "border-line-input text-muted hover:bg-panel2"}`}>Open only</button>
        <FilterBar rows={all.map(facts)} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />
      </div>
      <div ref={box} className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-line bg-panel">
        {!loggedIn ? <Empty>Log in to see positions.</Empty> : q.isLoading ? <Empty>Loading...</Empty> :
          <PositionsTable rows={rows} d={d} width={size.w} group={group} on={acts.positions} empty="No positions match." />}
      </div>
      {acts.dialogs}
    </div>
  );
}
