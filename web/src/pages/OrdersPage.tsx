import { Fragment, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, dash, expiryShort, KIND, niceName, num, PRODUCT, type Book, type Order } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { Empty } from "../components/ui";
import { ConfirmDialog, ModifyDialog } from "../components/Dialogs";
import FillDialog from "../components/FillDialog";
import { Checks, FilterBar, GroupToggle, groupRows, matches, useFilters, type GroupBy } from "../components/Filters";

type St = "all" | "open" | "done" | "bad";

const statusTone = (o: Order) => /rejected/i.test(o._status) ? "text-down bg-down/12" : /cancelling/i.test(o._status) ? "text-warn-ink bg-warn" : o._open ? "text-accent bg-accent/12" : /complete/i.test(o._status) ? "text-up bg-up/12" : "text-ink2 bg-white/6";

export default function OrdersPage() {
  const { loggedIn, fail, good, refresh } = useApp();
  const q = useBook();
  const qc = useQueryClient();
  const [st, setSt] = useState<St>("all");
  const [f, set, reset] = useFilters();
  const [group, setGroup] = useState<GroupBy>("none");
  const [edit, setEdit] = useState<Order | null>(null);
  const [fill, setFill] = useState<Order | null>(null);
  const [cancelAll, setCancelAll] = useState(false);
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const all = q.data?.orders ?? [];
  const isBad = (o: Order) => /rejected|cancelled/i.test(o._status);
  const facts = (o: Order) => ({ under: o._under, expiry: o._expiry, opt: o._opt, product: o.producttype, side: o.transactiontype, text: o.tradingsymbol });
  const counts = { all: all.length, open: all.filter((o) => o._open).length, done: all.filter((o) => /complete/i.test(o._status)).length, bad: all.filter(isBad).length };
  const rows = useMemo(() => all.filter((o) =>
    (st === "all" || (st === "open" ? o._open : st === "done" ? /complete/i.test(o._status) : isBad(o))) && matches(f, facts(o))), [all, st, f]); // eslint-disable-line
  const groups = useMemo(() => groupRows(rows, group, (o) => (group === "under" ? o._under : o._expiry ?? "")), [rows, group]);

  // The row changes the moment you press Cancel. The exchange's answer arrives on the live order feed.
  const cancel = async (o: Order) => {
    const before = qc.getQueryData<Book>(["book"]);
    qc.setQueryData<Book>(["book"], (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === o.orderid ? { ...x, _status: "cancelling", _open: false } : x)) });
    try {
      await api.cancel(o.variety, String(o.orderid));
      setTimeout(() => qc.invalidateQueries({ queryKey: ["book"] }), 1500);
    } catch (e) { qc.setQueryData(["book"], before); fail(e); }
  };
  const doCancelAll = async () => {
    try {
      const d = await api.cancelAll(); const b = d.results.find((r) => !r.ok);
      if (b) fail(b.error); else good(d.results.length ? "Cancel sent" : "Nothing to cancel", d.results.length ? `${d.results.length} open order(s) are being cancelled.` : "There are no open orders.");
      refresh();
    } catch (e) { fail(asError(e)); }
  };

  const tabs: [St, string][] = [["all", "All"], ["open", "Open"], ["done", "Completed"], ["bad", "Rejected / cancelled"]];
  return (
    <div className="page mx-auto flex h-full max-w-[1800px] flex-col gap-3 px-6 pb-4 pt-5">
      <div className="flex flex-wrap items-center gap-4">
        <h1 className="text-[20px] text-bright" style={{ letterSpacing: "-0.01em" }}>Orders</h1>
        <div className="flex gap-0.5 rounded-[8px] bg-panel p-0.5">
          {tabs.map(([id, l]) => (
            <button key={id} onClick={() => setSt(id)} className={`flex items-center gap-2 rounded-[6px] px-3.5 py-1.5 text-[13px] transition-colors ${st === id ? "bg-[#3a3d41] text-bright" : "text-muted hover:text-text"}`}>
              {l}<span className={`num text-xs ${st === id ? "text-ink2" : "text-muted"}`}>{counts[id]}</span>
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <button className="btn-ghost !py-1.5" disabled={!counts.open} onClick={() => setCancelAll(true)}>Cancel all open orders</button>
      </div>

      {q.data && q.data.issues.length > 0 && <Checks issues={q.data.issues} compact />}
      <FilterBar rows={all.map(facts)} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />

      <div className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-line bg-panel">
        {!loggedIn ? <Empty>Log in to see today's orders.</Empty> : q.isLoading ? <Empty>Loading...</Empty> : !rows.length ? <Empty>No orders match.</Empty> : (
          <table className="bt">
            <thead><tr>
              <th className="l">Side</th><th className="r">Qty</th><th className="l">Instrument</th><th className="l">Type</th>
              <th className="r">Limit price</th><th className="r">Trigger</th><th className="r">Avg fill</th><th className="l">Status</th><th className="l">Time</th><th />
            </tr></thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.label}>
                  {group !== "none" && <tr className="grp"><td colSpan={10}>{group === "expiry" ? expiryShort(g.label) : g.label}<span className="ml-3 text-muted">{g.rows.length} orders, {g.rows.filter((o) => o._open).length} open</span></td></tr>}
                  {g.rows.map((o) => {
                    const buy = o.transactiontype === "BUY", filled = num(o.filledshares), qty = num(o.quantity);
                    const hasNote = !!o._note;
                    const isDone = (x: Order) => /complete/i.test(x._status) && num(x.filledshares) > 0;
                    return (
                      <Fragment key={String(o.orderid)}>
                        <tr title={`${o.tradingsymbol}  ·  order ${o.orderid}`} className={isDone(o) ? "cursor-pointer" : ""} onClick={isDone(o) ? () => setFill(o) : undefined}>
                          <td><span className={`inline-block min-w-[48px] rounded-[4px] px-2 py-1 text-center text-xs ${buy ? "bg-up/14 text-up" : "bg-down/14 text-down"}`}>{buy ? "BUY" : "SELL"}</span></td>
                          <td className="r text-bright">{qty}{filled > 0 && filled < qty && <span className="ml-1 text-xs text-muted">({filled} filled)</span>}</td>
                          <td style={{ minWidth: 220 }}>
                            <div className="text-bright" style={{ fontWeight: 500 }}>{niceName(o)}</div>
                            <div className="text-xs text-muted">{[expiryShort(o._expiry), PRODUCT[o.producttype] ?? o.producttype].filter(Boolean).join("  ·  ")}</div>
                          </td>
                          <td className="dim">{KIND[o.ordertype] ?? o.ordertype}</td>
                          <td className="r">{dash(o.price)}</td>
                          <td className="r">{dash(o.triggerprice)}</td>
                          <td className="r">{dash(o.averageprice)}</td>
                          <td><span className={`inline-block rounded-[4px] px-2 py-1 text-xs ${statusTone(o)}`}>{o._status.replace(/^./, (c) => c.toUpperCase())}</span></td>
                          <td className="dim">{(o.updatetime || "").split(" ").pop()}</td>
                          <td className="r">
                            {o._open && <><button className="mini" onClick={() => setEdit(o)}>Modify</button><button className="mini mini-down" onClick={() => cancel(o)}>Cancel</button></>}
                            {isDone(o) && <button className="mini" onClick={(e) => { e.stopPropagation(); setFill(o); }}>Manage</button>}
                          </td>
                        </tr>
                        {hasNote && <tr className="note"><td /><td /><td colSpan={8} className={/rejected/i.test(o._status) ? "text-down" : "text-muted"}>{o._note}</td></tr>}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <ModifyDialog order={edit} onClose={() => setEdit(null)} />}
      {fill && <FillDialog order={fill} positions={q.data?.positions ?? []} onClose={() => setFill(null)} />}
      {cancelAll && <ConfirmDialog title="Cancel all open orders" action="Cancel all orders" onClose={() => setCancelAll(false)} onYes={doCancelAll}
        body="Every order that is still open or waiting for its trigger is cancelled." />}
    </div>
  );
}
