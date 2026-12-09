import { useEffect, useMemo, useState } from "react";
import type { Order } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useOrderActions } from "../components/OrderActions";
import OrdersTable from "../components/OrdersTable";
import { DensityControl, pickDensity, useBox, usePref } from "../components/density";
import { ChecksStrip, FilterBar, GroupToggle, groupRows, matches, useFilters, type GroupBy } from "../components/Filters";
import { Empty } from "../components/ui";

type St = "all" | "open" | "done" | "bad";

export default function OrdersPage() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  const [st, setSt] = useState<St>("all");
  const [f, set, reset] = useFilters();
  const [group, setGroup] = useState<GroupBy>("none");
  const [pref, setPref] = usePref("ex-density");
  const [box, size] = useBox<HTMLDivElement>();
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const all = q.data?.orders ?? [];
  const acts = useOrderActions(q.data?.positions ?? []);
  const isBad = (o: Order) => /rejected|cancelled/i.test(o._status);
  const facts = (o: Order) => ({ under: o._under, expiry: o._expiry, opt: o._opt, product: o.producttype, side: o.transactiontype, text: o.tradingsymbol });
  const counts = { all: all.length, open: all.filter((o) => o._open).length, done: all.filter((o) => /complete/i.test(o._status)).length, bad: all.filter(isBad).length };
  // working orders first, so what needs attention is always at the top
  const rows = useMemo(() => all
    .filter((o) => (st === "all" || (st === "open" ? o._open : st === "done" ? /complete/i.test(o._status) : isBad(o))) && matches(f, facts(o)))
    .sort((a, b) => Number(b._open) - Number(a._open)), [all, st, f]); // eslint-disable-line
  const nGroups = group === "none" ? 0 : groupRows(rows, group, (o) => (group === "under" ? o._under : o._expiry ?? "")).length;
  const d = pickDensity(pref, size.h, rows.length, nGroups, rows.filter((o) => o._note).length);

  const tabs: [St, string][] = [["all", "All"], ["open", "Open"], ["done", "Completed"], ["bad", "Rejected / cancelled"]];
  return (
    <div className="page mx-auto flex h-full max-w-[2000px] flex-col gap-2.5 px-5 pb-3 pt-3.5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <h1 className="text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>Orders</h1>
        <div className="flex gap-0.5 rounded-[8px] bg-panel p-0.5">
          {tabs.map(([id, l]) => (
            <button key={id} onClick={() => setSt(id)} className={`flex items-center gap-2 rounded-[6px] px-3 py-1 text-[13px] transition-colors ${st === id ? "bg-[#3a3d41] text-bright" : "text-muted hover:text-text"}`}>
              {l}<span className={`num text-xs ${st === id ? "text-ink2" : "text-muted"}`}>{counts[id]}</span>
            </button>
          ))}
        </div>
        {q.data && <ChecksStrip issues={q.data.issues} />}
        <div className="flex-1" />
        <DensityControl value={pref} onChange={setPref} />
        <button className="btn-ghost !px-3 !py-1.5 text-xs" disabled={!all.some((o) => o._open && !o._app_only)} onClick={acts.askCancelAll}>Cancel all open</button>
      </div>
      <FilterBar rows={all.map(facts)} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />
      <div ref={box} className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-line bg-panel">
        {!loggedIn ? <Empty>Log in to see today's orders.</Empty> : q.isLoading ? <Empty>Loading...</Empty> :
          <OrdersTable rows={rows} d={d} width={size.w} group={group} on={acts.orders} empty="No orders match." />}
      </div>
      {acts.dialogs}
    </div>
  );
}
