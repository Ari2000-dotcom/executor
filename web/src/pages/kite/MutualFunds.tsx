// Coin mutual funds. Kite only lets an app read them: buying needs payment from your bank, on Zerodha's own site.
import { createMemo, createSignal, Show } from "solid-js";
import { api } from "../../api";
import { column, INPUT, Table, useAsk } from "./common";

const fields = (line: string) => (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((f) => f.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"'));

export default function KiteFunds() {
  const { busy, ask, Problem } = useAsk();
  const [holdings, setHoldings] = createSignal<any[]>([]);
  const [sips, setSips] = createSignal<any[]>([]);
  const [orders, setOrders] = createSignal<any[]>([]);
  const [csv, setCsv] = createSignal("");
  const [q, setQ] = createSignal("");
  ask(async () => {
    setHoldings((await api.kite<any[]>("GET", "/mf/holdings")) ?? []);
    setSips((await api.kite<any[]>("GET", "/mf/sips")) ?? []);
    setOrders((await api.kite<any[]>("GET", "/mf/orders")) ?? []);
  });
  const all = createMemo(() => {
    const [head, ...rows] = csv().split(/\r?\n/).filter(Boolean);
    const names = head ? fields(head) : [];
    return rows.map((r) => Object.fromEntries(fields(r).map((v, i) => [names[i], v])));
  });
  const found = createMemo(() => { const words = q().toLowerCase().split(/\s+/).filter(Boolean); return words.length ? all().filter((f) => words.every((w) => `${f.name} ${f.amc} ${f.tradingsymbol}`.toLowerCase().includes(w))).slice(0, 100) : []; });
  return (
    <div class="space-y-3">
      <Problem />
      <div class="sect">Holdings</div>
      <Table rows={holdings()} empty="No mutual fund holdings." cols={[column("Fund", "fund"), column("Folio", "folio"), column("Units", "quantity"), column("Average", "average_price"), column("NAV", "last_price"), column("P&L", "pnl")]} />
      <div class="sect">SIPs</div>
      <Table rows={sips()} empty="No SIPs." cols={[column("Fund", "fund"), column("Amount", "instalment_amount"), column("Every", "frequency"), column("Status", "status"), column("Next", "next_instalment")]} />
      <div class="sect">Orders, last 7 days</div>
      <Table rows={orders()} empty="No mutual fund orders." cols={[column("Time", "order_timestamp"), column("Fund", "fund"), column("Side", "transaction_type"), column("Amount", "amount"), column("Status", "status"), column("Message", "status_message")]} />
      <div class="sect">Find a fund</div>
      <div class="flex max-w-[520px] gap-2">
        <input class={INPUT} value={q()} placeholder="Fund name" aria-label="Fund name" onInput={(e) => setQ(e.currentTarget.value)} />
        <button type="button" class="btn-ghost btn-sm whitespace-nowrap" disabled={busy()} onClick={() => ask(async () => { setCsv(await api.kite<string>("GET", "/mf/instruments")); })}>Load fund list</button>
      </div>
      <Show when={csv()}><Table rows={found()} empty="Type part of a fund's name." cols={[column("Fund", "name"), column("Plan", "plan"), column("NAV", "last_price"), column("Minimum", "minimum_purchase_amount"), column("ISIN", "tradingsymbol")]} /></Show>
    </div>
  );
}
