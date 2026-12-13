import { createEffect, createMemo, createSignal, Show, untrack, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import CircleCheck from "lucide-solid/icons/circle-check";
import Clock3 from "lucide-solid/icons/clock-3";
import XCircle from "lucide-solid/icons/circle-x";
import type { LucideIcon } from "lucide-solid";
import { useApp } from "../store";
import { useAccounts, useBook } from "../hooks";
import { useShown } from "../screen";
import { useAllBooks, useMulti } from "../multi";
import AccountRail from "../components/AccountRail";
import ScopeSwitch from "../components/ScopeSwitch";
import BulkDialog from "../components/BulkDialog";
import type { Order } from "../api";
import { useOrderActions } from "../components/OrderActions";
import OrdersTable from "../components/OrdersTable";
import PositionPanel from "../components/PositionPanel";
import { Empty } from "../components/ui";
import Flag from "../components/Flag";

/** A container holding one table, its title drawn as the open tab. */
function Pane(props: { icon: LucideIcon; title: string; count: number; tone?: "" | "warn" | "quiet"; tip: string; note?: JSX.Element; right?: JSX.Element; children: JSX.Element }) {
  return (
    <section class="panel flex shrink-0 flex-col overflow-hidden">
      <header class="pane-strip">
        <h2 class="pane-tab" title={props.tip}><Dynamic component={props.icon} size={14} />{props.title}<span class={`count ${props.tone ?? ""}`}>{props.count}</span></h2>
        {props.note && <span class="min-w-0 truncate text-[12px] text-muted">{props.note}</span>}
        <div class="flex-1" />
        {props.right}
      </header>
      {props.children}
    </section>
  );
}

const PAGE = "page mx-auto flex h-full max-w-[2000px] p-1.5";

/** Positions, working orders and executed orders on one screen, all live: for one account or several together. */
export default function DeskPage() {
  const accounts = useAccounts();
  const multi = useMulti();
  return <Show when={multi().all && (accounts.data?.length ?? 0) > 1} fallback={<One />}><Several /></Show>;
}

function One() {
  const app = useApp();
  const q = useBook();
  createEffect(() => { const e = q.error; if (e) untrack(() => app.fail(e)); });
  const positions = createMemo(() => q.data?.positions ?? []);
  const acts = useOrderActions(positions);
  return (
    <div class={`${PAGE} flex-col gap-1.5 overflow-y-auto`}>
      <PositionPanel id="desk-positions" lead={<ScopeSwitch />} positions={positions()} loggedIn={app.loggedIn} on={acts.positions} onExitAll={acts.askExitAll} />
      <Orders orders={q.data?.orders ?? []} loggedIn={app.loggedIn} on={acts.orders} cancelAll={acts.askCancelAll} id="desk" group="hour" />
      <acts.Dialogs />
    </div>
  );
}

function Several() {
  const shown = useShown();
  const accountsQ = useAccounts();
  const accounts = createMemo(() => accountsQ.data ?? []);
  const all = useAllBooks(accounts, shown);
  const acts = useOrderActions(() => all.positions);
  const [bulk, setBulk] = createSignal<"exit" | "cancel" | null>(null);
  return (
    <div class={`${PAGE} gap-1.5`}>
      <AccountRail accounts={accounts()} chosen={all.chosen} state={all.state} every={all.every} show="positions" />
      <div class="flex min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto">
        <PositionPanel id="desk-positions-all" lead={<ScopeSwitch />} multi={{ money: all.money, accounts: all.chosen.length }} positions={all.positions} loggedIn={all.chosen.length > 0}
          on={acts.positions} onExitAll={() => setBulk("exit")} />
        <Orders orders={all.orders} loggedIn={all.chosen.length > 0} on={acts.orders} cancelAll={() => setBulk("cancel")} id="desk-all" group="account" />
      </div>
      <acts.Dialogs />
      <Show when={bulk()}><BulkDialog kind={bulk()!} accounts={all.chosen} state={all.state} onClose={() => setBulk(null)} /></Show>
    </div>
  );
}

/** The two order panes under the positions. */
function Orders(props: { orders: Order[]; loggedIn: boolean; on: ReturnType<typeof useOrderActions>["orders"]; cancelAll: () => void; id: string; group: "hour" | "account" }) {
  const working = createMemo(() => props.orders.filter((o) => o._open));
  const history = createMemo(() => props.orders.filter((o) => !o._open));
  const done = () => history().filter((o) => /complete/i.test(o._status)).length;
  const rejected = () => history().filter((o) => /rejected/i.test(o._status)).length;
  return (
    <>
      <Pane icon={Clock3} title="Open orders" count={working().length} tone="warn" tip={`${working().length} orders waiting at the exchange`}
        right={<button type="button" class="act act-all" disabled={!working().some((o) => !o._app_only)} onClick={props.cancelAll}><XCircle size={13} />Cancel all</button>}>
        <Show when={props.loggedIn} fallback={<Empty>Log in to see orders.</Empty>}>
          <OrdersTable id={`${props.id}-open`} rows={working()} group={props.group} d="roomy" on={props.on} empty="Nothing is waiting at the exchange." />
        </Show>
      </Pane>
      <Pane icon={CircleCheck} title="Executed orders" count={history().length} tone="quiet" tip={`${history().length} orders finished today`}
        note={<span class="flex items-center gap-1.5">{done()} completed<Show when={rejected() > 0}><span class="text-faint">·</span><span class="flex items-center gap-1 font-medium text-down"><Flag size={13} />{rejected()} rejected</span></Show></span>}>
        <Show when={props.loggedIn}><OrdersTable id={`${props.id}-done`} rows={history()} group={props.group} d="roomy" on={props.on} empty="No completed or rejected orders yet." /></Show>
      </Pane>
    </>
  );
}
