import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import CircleAlert from "lucide-solid/icons/circle-alert";
import CircleCheck from "lucide-solid/icons/circle-check";
import Clock3 from "lucide-solid/icons/clock-3";
import Download from "lucide-solid/icons/download";
import ListOrdered from "lucide-solid/icons/list-ordered";
import XCircle from "lucide-solid/icons/circle-x";
import { expiryShort, niceName, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import { saveCsv } from "../csv";
import { useAccounts, useBook } from "../hooks";
import { useAllBooks, useMulti } from "../multi";
import AccountRail from "../components/AccountRail";
import ScopeSwitch from "../components/ScopeSwitch";
import BulkDialog from "../components/BulkDialog";
import { useOrderActions } from "../components/OrderActions";
import OrdersTable from "../components/OrdersTable";
import FilterButton, { Choice, FilterRow, Select } from "../components/FilterButton";
import { OptionChip } from "../components/InstrumentCell";
import { F0, matches, type F, type GroupBy } from "../components/Filters";
import { Empty } from "../components/ui";
import { focusMe } from "../ext";

type St = "all" | "open" | "done" | "bad";
const TABS = [
  { id: "all" as const, label: "All orders", icon: ListOrdered },
  { id: "open" as const, label: "Open", icon: Clock3 },
  { id: "done" as const, label: "Completed", icon: CircleCheck },
  { id: "bad" as const, label: "Rejected / cancelled", icon: CircleAlert },
];
const isBad = (o: Order) => /rejected|cancelled/i.test(o._status);
const inTab = (st: St, o: Order) => st === "all" || (st === "open" ? o._open : st === "done" ? /complete/i.test(o._status) : isBad(o));
const facts = (o: Order) => ({ under: o._under, expiry: o._expiry, opt: o._opt, product: o.producttype, side: o.transactiontype, text: `${niceName(o)} ${expiryShort(o._expiry)} ${o.tradingsymbol}` });

const PAGE = "page mx-auto flex h-full max-w-[2000px] p-1.5";

export default function OrdersPage() {
  const accounts = useAccounts();
  const multi = useMulti();
  return <Show when={multi().all && (accounts.data?.length ?? 0) > 1} fallback={<One />}><Several /></Show>;
}

function One() {
  const app = useApp();
  const q = useBook();
  createEffect(() => { const e = q.error; if (e) untrack(() => app.fail(e)); });
  return (
    <div class={`${PAGE} flex-col`}>
      <Orders all={q.data?.orders ?? []} positions={q.data?.positions ?? []} loggedIn={app.loggedIn} loading={q.isLoading} />
    </div>
  );
}

function Several() {
  const shown = useShown();
  const accountsQ = useAccounts();
  const accounts = createMemo(() => accountsQ.data ?? []);
  const books = useAllBooks(accounts, shown);
  const [bulk, setBulk] = createSignal(false);
  return (
    <div class={`${PAGE} gap-1.5`}>
      <AccountRail accounts={accounts()} chosen={books.chosen} state={books.state} every={books.every} show="orders" />
      <div class="flex min-w-0 flex-1 flex-col">
        <Orders multi={{ accounts: books.chosen.length, cancelAll: () => setBulk(true) }} all={books.orders} positions={books.positions} loggedIn={books.chosen.length > 0} loading={books.loading && !books.orders.length} />
      </div>
      <Show when={bulk()}><BulkDialog kind="cancel" accounts={books.chosen} state={books.state} onClose={() => setBulk(false)} /></Show>
    </div>
  );
}

/** The order book with its tabs and filters. With `multi`, the rows belong to several accounts. */
function Orders(props: { all: Order[]; positions: Position[]; loggedIn: boolean; loading: boolean; multi?: { accounts: number; cancelAll: () => void } }) {
  const [st, setSt] = createSignal<St>("all");
  // each tab keeps its own filters
  const [byTab, setByTab] = createSignal<Record<St, F>>({ all: F0, open: F0, done: F0, bad: F0 });
  const f = () => byTab()[st()];
  const set = (p: Partial<F>) => setByTab((x) => ({ ...x, [st()]: { ...x[st()], ...p } }));
  const [group, setGroup] = createSignal<GroupBy>(props.multi ? "account" : "hour");
  const acts = useOrderActions(() => props.positions);
  // working orders first, so what needs attention is always at the top
  const rows = createMemo(() => props.all.filter((o) => inTab(st(), o) && matches(f(), facts(o))).sort((a, b) => Number(b._open) - Number(a._open)));
  const unders = createMemo(() => [...new Set(props.all.map((o) => o._under))].sort());
  const applied = createMemo(() => (Object.keys(f()) as (keyof F)[]).filter((k) => f()[k]).map((k) => ({
    label: k === "q" ? `"${f().q}"` : k === "side" ? (f().side === "BUY" ? "Buy" : "Sell") : f()[k],
    off: () => set({ [k]: "" }),
  })));
  const exportCsv = () => saveCsv("orders",
    ["Account", "Time", "Order no", "Symbol", "Side", "Product", "Type", "Quantity", "Filled", "Price", "Trigger", "Avg fill", "Status", "Note"],
    rows().map((o) => [o._acct?.label ?? "", o.updatetime, o.orderid, o.tradingsymbol, o.transactiontype, o.producttype, o.ordertype, o.quantity, o.filledshares, o.price, o.triggerprice, o.averageprice, o._status, o._note]));
  const Option = (p: { id: GroupBy; label: string }) => <option value={p.id} selected={group() === p.id}>{p.label}</option>;

  return (
    <>
      <section class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header class="pane-strip">
          <ScopeSwitch />
          <div class="pane-tabs" role="tablist">
            <For each={TABS}>
              {(t) => {
                const n = () => props.all.filter((o) => inTab(t.id, o)).length;
                return (
                  <button type="button" role="tab" aria-selected={st() === t.id} class="pane-tab" onClick={() => setSt(t.id)}>
                    <Dynamic component={t.icon} size={14} />{t.label}<span class={`count ${t.id === "open" && n() ? "warn" : st() === t.id ? "" : "quiet"}`}>{n()}</span>
                  </button>
                );
              }}
            </For>
          </div>
          <div class="flex-1" />
          <button type="button" class="filter-btn" disabled={!rows().length} title="Save the orders shown as a CSV file" onClick={exportCsv}><Download size={13} />CSV</button>
          <FilterButton active={applied()} onClear={() => set(F0)} result={`${rows().length} of ${props.all.filter((o) => inTab(st(), o)).length} orders`}>
            <FilterRow label="Symbol"><input ref={focusMe} value={f().q} onInput={(e) => set({ q: e.currentTarget.value })} placeholder="Search symbol" aria-label="Search symbol" class="input !h-[28px] !text-[12px]" /></FilterRow>
            <FilterRow label="Underlying"><Select label="Underlying" value={f().under} onChange={(under) => set({ under })} options={unders().map((u) => [u, u])} /></FilterRow>
            <FilterRow label="Option"><Choice value={f().opt} onChange={(opt) => set({ opt })} choices={[{ id: "CE", label: <OptionChip kind="CE" />, tone: "ce" }, { id: "PE", label: <OptionChip kind="PE" />, tone: "pe" }]} /></FilterRow>
            <FilterRow label="Side"><Choice value={f().side} onChange={(side) => set({ side })} choices={[{ id: "BUY", label: "Buy", tone: "buy" }, { id: "SELL", label: "Sell", tone: "sell" }]} /></FilterRow>
            <FilterRow label="Product"><Choice value={f().product} onChange={(product) => set({ product })} choices={[{ id: "INTRADAY", label: "Intraday" }, { id: "CARRYFORWARD", label: "Carry forward" }]} /></FilterRow>
            <FilterRow label="Group by">
              <select value={group()} aria-label="Group by" onChange={(e) => setGroup(e.currentTarget.value as GroupBy)} class="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none">
                {props.multi && <><Option id="account" label="Account" /><Option id="instrument" label="Instrument" /></>}
                <Option id="hour" label="Hour" /><Option id="none" label="None" /><Option id="under" label="Underlying" /><Option id="expiry" label="Expiry" />
              </select>
            </FilterRow>
          </FilterButton>
          <button type="button" class="act act-all" disabled={props.multi ? !props.multi.accounts : !props.all.some((o) => o._open && !o._app_only)} onClick={() => (props.multi ? props.multi.cancelAll() : acts.askCancelAll())}
            title={props.multi ? "Cancel every open order in the ticked accounts. The accounts are listed first" : undefined}><XCircle size={13} />{props.multi ? `Cancel all · ${props.multi.accounts} acct` : "Cancel all open"}</button>
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <Show when={props.loggedIn} fallback={<Empty>{props.multi ? "Tick a logged in account to see its orders." : "Log in to see today's orders."}</Empty>}>
            <Show when={!props.loading} fallback={<Empty>Loading...</Empty>}>
              <OrdersTable id={props.multi ? "orders-all" : "orders"} rows={rows()} d="roomy" group={group()} on={acts.orders} empty="No orders here." />
            </Show>
          </Show>
        </div>
      </section>
      <acts.Dialogs />
    </>
  );
}
