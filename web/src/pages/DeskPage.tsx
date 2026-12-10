import { useEffect, type ReactNode } from "react";
import { CircleCheck, Clock3, XCircle, type LucideIcon } from "lucide-react";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useOrderActions } from "../components/OrderActions";
import OrdersTable from "../components/OrdersTable";
import PositionPanel from "../components/PositionPanel";
import { Empty } from "../components/ui";
import Flag from "../components/Flag";

/** A container holding one table, its title drawn as the open tab. */
function Pane({ icon: Icon, title, count, tone = "", tip, note, right, children }: {
  icon: LucideIcon; title: string; count: number; tone?: "" | "warn" | "quiet"; tip: string; note?: ReactNode; right?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="panel flex shrink-0 flex-col overflow-hidden">
      <header className="pane-strip">
        <h2 className="pane-tab" title={tip}><Icon size={14} aria-hidden />{title}<span className={`count ${tone}`}>{count}</span></h2>
        {note && <span className="min-w-0 truncate text-[12px] text-muted">{note}</span>}
        <div className="flex-1" />
        {right}
      </header>
      {children}
    </section>
  );
}

/** Positions, working orders and executed orders on one screen, all live. */
export default function DeskPage() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const orders = q.data?.orders ?? [];
  const positions = q.data?.positions ?? [];
  const acts = useOrderActions(positions);
  const working = orders.filter((o) => o._open);
  const history = orders.filter((o) => !o._open);
  const done = history.filter((o) => /complete/i.test(o._status)).length;
  const rejected = history.filter((o) => /rejected/i.test(o._status)).length;

  return (
    <div className="page mx-auto flex h-full max-w-[2000px] flex-col gap-1.5 overflow-y-auto p-1.5">
      <PositionPanel id="desk-positions" positions={positions} loggedIn={loggedIn} on={acts.positions} onExitAll={acts.askExitAll} />
      <Pane icon={Clock3} title="Open orders" count={working.length} tone="warn" tip={`${working.length} orders waiting at the exchange`}
        right={<button type="button" className="act act-all" disabled={!working.some((o) => !o._app_only)} onClick={acts.askCancelAll}><XCircle size={13} aria-hidden />Cancel all</button>}>
        {!loggedIn ? <Empty>Log in to see orders.</Empty> :
          <OrdersTable id="desk-open" rows={working} group="hour" d="roomy" on={acts.orders} empty="Nothing is waiting at the exchange." />}
      </Pane>
      <Pane icon={CircleCheck} title="Executed orders" count={history.length} tone="quiet" tip={`${history.length} orders finished today`}
        note={<span className="flex items-center gap-1.5">{done} completed{rejected > 0 && <><span className="text-faint">·</span><span className="flex items-center gap-1 font-medium text-down"><Flag size={13} />{rejected} rejected</span></>}</span>}>
        {loggedIn && <OrdersTable id="desk-done" rows={history} group="hour" d="roomy" on={acts.orders} empty="No completed or rejected orders yet." />}
      </Pane>
      {acts.dialogs}
    </div>
  );
}
