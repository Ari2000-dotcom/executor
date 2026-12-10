import { useEffect, useMemo, useState } from "react";
import { CircleAlert, CircleCheck, Clock3, ListOrdered, XCircle } from "lucide-react";
import { expiryShort, niceName, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import { saveCsv } from "../csv";
import { Download } from "lucide-react";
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
  const accounts = useAccounts().data ?? [];
  return useMulti().all && accounts.length > 1 ? <Several /> : <One />;
}

function One() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line
  return (
    <div className={`${PAGE} flex-col`}>
      <Orders all={q.data?.orders ?? []} positions={q.data?.positions ?? []} loggedIn={loggedIn} loading={q.isLoading} />
    </div>
  );
}

function Several() {
  const shown = useShown();
  const accounts = useAccounts().data ?? [];
  const books = useAllBooks(accounts, shown);
  const [bulk, setBulk] = useState(false);
  return (
    <div className={`${PAGE} gap-1.5`}>
      <AccountRail accounts={accounts} chosen={books.chosen} state={books.state} every={books.every} show="orders" />
      <div className="flex min-w-0 flex-1 flex-col">
        <Orders multi={{ accounts: books.chosen.length, cancelAll: () => setBulk(true) }} all={books.orders} positions={books.positions} loggedIn={books.chosen.length > 0} loading={books.loading && !books.orders.length} />
      </div>
      {bulk && <BulkDialog kind="cancel" accounts={books.chosen} state={books.state} onClose={() => setBulk(false)} />}
    </div>
  );
}

/** The order book with its tabs and filters. With `multi`, the rows belong to several accounts. */
function Orders({ all, positions, loggedIn, loading, multi }: { all: Order[]; positions: Position[]; loggedIn: boolean; loading: boolean; multi?: { accounts: number; cancelAll: () => void } }) {
  const [st, setSt] = useState<St>("all");
  // each tab keeps its own filters
  const [byTab, setByTab] = useState<Record<St, F>>({ all: F0, open: F0, done: F0, bad: F0 });
  const f = byTab[st];
  const set = (p: Partial<F>) => setByTab((x) => ({ ...x, [st]: { ...x[st], ...p } }));
  const [group, setGroup] = useState<GroupBy>(multi ? "account" : "hour");
  const acts = useOrderActions(positions);
  // working orders first, so what needs attention is always at the top
  const rows = useMemo(() => all.filter((o) => inTab(st, o) && matches(f, facts(o))).sort((a, b) => Number(b._open) - Number(a._open)), [all, st, f]);
  const unders = [...new Set(all.map((o) => o._under))].sort();
  const applied = (Object.keys(f) as (keyof F)[]).filter((k) => f[k]).map((k) => ({
    label: k === "q" ? `"${f.q}"` : k === "side" ? (f.side === "BUY" ? "Buy" : "Sell") : f[k],
    off: () => set({ [k]: "" }),
  }));

  return (
    <>
      <section className="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header className="pane-strip">
          <ScopeSwitch />
          <div className="pane-tabs" role="tablist">
            {TABS.map((t) => {
              const n = all.filter((o) => inTab(t.id, o)).length;
              return (
                <button type="button" role="tab" key={t.id} aria-selected={st === t.id} className="pane-tab" onClick={() => setSt(t.id)}>
                  <t.icon size={14} aria-hidden />{t.label}<span className={`count ${t.id === "open" && n ? "warn" : st === t.id ? "" : "quiet"}`}>{n}</span>
                </button>
              );
            })}
          </div>
          <div className="flex-1" />
          <button type="button" className="filter-btn" disabled={!rows.length} title="Save the orders shown as a CSV file" onClick={() => saveCsv("orders",
            ["Account", "Time", "Order no", "Symbol", "Side", "Product", "Type", "Quantity", "Filled", "Price", "Trigger", "Avg fill", "Status", "Note"],
            rows.map((o) => [o._acct?.label ?? "", o.updatetime, o.orderid, o.tradingsymbol, o.transactiontype, o.producttype, o.ordertype, o.quantity, o.filledshares, o.price, o.triggerprice, o.averageprice, o._status, o._note]))}><Download size={13} aria-hidden />CSV</button>
          <FilterButton active={applied} onClear={() => set(F0)} result={`${rows.length} of ${all.filter((o) => inTab(st, o)).length} orders`}>
            <FilterRow label="Symbol"><input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search symbol" aria-label="Search symbol" autoFocus className="input !h-[28px] !text-[12px]" /></FilterRow>
            <FilterRow label="Underlying"><Select label="Underlying" value={f.under} onChange={(under) => set({ under })} options={unders.map((u) => [u, u])} /></FilterRow>
            <FilterRow label="Option"><Choice value={f.opt} onChange={(opt) => set({ opt })} choices={[{ id: "CE", label: <OptionChip kind="CE" />, tone: "ce" }, { id: "PE", label: <OptionChip kind="PE" />, tone: "pe" }]} /></FilterRow>
            <FilterRow label="Side"><Choice value={f.side} onChange={(side) => set({ side })} choices={[{ id: "BUY", label: "Buy", tone: "buy" }, { id: "SELL", label: "Sell", tone: "sell" }]} /></FilterRow>
            <FilterRow label="Product"><Choice value={f.product} onChange={(product) => set({ product })} choices={[{ id: "INTRADAY", label: "Intraday" }, { id: "CARRYFORWARD", label: "Carry forward" }]} /></FilterRow>
            <FilterRow label="Group by">
              <select value={group} aria-label="Group by" onChange={(e) => setGroup(e.target.value as GroupBy)} className="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none">
                {multi && <><option value="account">Account</option><option value="instrument">Instrument</option></>}<option value="hour">Hour</option><option value="none">None</option><option value="under">Underlying</option><option value="expiry">Expiry</option>
              </select>
            </FilterRow>
          </FilterButton>
          <button type="button" className="act act-all" disabled={multi ? !multi.accounts : !all.some((o) => o._open && !o._app_only)} onClick={multi ? multi.cancelAll : acts.askCancelAll}
            title={multi ? "Cancel every open order in the ticked accounts. The accounts are listed first" : undefined}><XCircle size={13} aria-hidden />{multi ? `Cancel all · ${multi.accounts} acct` : "Cancel all open"}</button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!loggedIn ? <Empty>{multi ? "Tick a logged in account to see its orders." : "Log in to see today's orders."}</Empty> : loading ? <Empty>Loading...</Empty> :
            <OrdersTable id={multi ? "orders-all" : "orders"} rows={rows} d="roomy" group={group} on={acts.orders} empty="No orders here." />}
        </div>
      </section>
      {acts.dialogs}
    </>
  );
}
