// Zerodha's own price alerts: they ring even when Executor is closed, and an ATO alert places an order by itself.
import { createSignal, Show } from "solid-js";
import { api, inr, num, type Instr } from "../../api";
import { ConfirmDialog } from "../../components/Dialogs";
import { Choose, column, Field, INPUT, Picker, Table, text, useAsk } from "./common";

type Alert = { uuid: string; name: string; type: string; status: string; lhs_exchange: string; lhs_tradingsymbol: string; operator: string; rhs_type: string; rhs_constant: number; rhs_exchange: string; rhs_tradingsymbol: string; alert_count: number; created_at: string };
const EMPTY = { name: "", type: "simple", exchange: "NSE", symbol: "", operator: ">=", rhs: "constant", value: "", rExchange: "NSE", rSymbol: "", side: "BUY", product: "CNC", orderType: "MARKET", quantity: "1", price: "", status: "enabled" };

export default function KiteAlerts() {
  const { busy, ask, Problem } = useAsk();
  const [list, setList] = createSignal<Alert[]>([]);
  const [history, setHistory] = createSignal<{ name: string; rows: any[] } | null>(null);
  const [f, setF] = createSignal(EMPTY);
  const set = (p: Partial<typeof EMPTY>) => setF((x) => ({ ...x, ...p }));
  const [editing, setEditing] = createSignal<string | null>(null);
  const [order, setOrder] = createSignal<Instr | null>(null);
  const [drop, setDrop] = createSignal<Alert | null>(null);
  const [review, setReview] = createSignal(false);

  const load = () => ask(async () => { setList((await api.kite<Alert[]>("GET", "/alerts")) ?? []); });
  load();

  const problem = () => {
    const x = f();
    if (!x.name.trim()) return "Give the alert a name.";
    if (!x.symbol.trim()) return "Enter the symbol to watch.";
    if (x.rhs === "constant" ? !(num(x.value) > 0) : !x.rSymbol.trim()) return "Enter what to compare with.";
    if (x.type === "ato" && !order()) return "Pick the instrument the order is for.";
    if (x.type === "ato" && !(num(x.quantity) >= 1)) return "Enter the order quantity.";
    if (x.type === "ato" && x.orderType === "LIMIT" && !(num(x.price) > 0)) return "Enter the order price.";
    return null;
  };

  const save = () => ask(async () => {
    const x = f(), i = order(), id = editing();
    const form: [string, string][] = [["name", x.name.trim()], ["type", x.type], ["lhs_exchange", x.exchange], ["lhs_tradingsymbol", x.symbol.trim().toUpperCase()], ["lhs_attribute", "LastTradedPrice"], ["operator", x.operator], ["rhs_type", x.rhs]];
    if (x.rhs === "constant") form.push(["rhs_constant", x.value]);
    else form.push(["rhs_exchange", x.rExchange], ["rhs_tradingsymbol", x.rSymbol.trim().toUpperCase()], ["rhs_attribute", "LastTradedPrice"]);
    if (x.type === "ato" && i) {
      const price = x.orderType === "LIMIT" ? num(x.price) : 0;
      form.push(["basket", JSON.stringify({ name: x.name.trim(), type: "alert", tags: [], items: [{ type: "insert", tradingsymbol: i.symbol, exchange: i.exchange, weight: 10000, params: { transaction_type: x.side, product: x.product, order_type: x.orderType, validity: "DAY", validity_ttl: 1, quantity: num(x.quantity), price, trigger_price: 0, disclosed_quantity: 0, last_price: 0, variety: "regular", tags: [], squareoff: 0, stoploss: 0, trailing_stoploss: 0, iceberg_legs: 0, market_protection: x.orderType === "MARKET" ? -1 : 0 } }] })]);
    }
    if (id) form.push(["status", x.status]);
    await api.kite(id ? "PUT" : "POST", id ? `/alerts/${id}` : "/alerts", { form });
    setF(EMPTY); setEditing(null); setOrder(null);
    setList((await api.kite<Alert[]>("GET", "/alerts")) ?? []);
  });

  const edit = (a: Alert) => {
    setEditing(a.uuid);
    setF({ ...EMPTY, name: a.name, type: a.type, exchange: a.lhs_exchange, symbol: a.lhs_tradingsymbol, operator: a.operator, rhs: a.rhs_type, value: String(a.rhs_constant ?? ""), rExchange: a.rhs_exchange || "NSE", rSymbol: a.rhs_tradingsymbol, status: a.status });
  };
  const remove = (a: Alert) => ask(async () => { await api.kite("DELETE", "/alerts", { query: [["uuid", a.uuid]] }); setList((await api.kite<Alert[]>("GET", "/alerts")) ?? []); });
  const show = (a: Alert) => ask(async () => { setHistory({ name: a.name, rows: (await api.kite<any[]>("GET", `/alerts/${a.uuid}/history`)) ?? [] }); });
  const EXCHANGES = ["NSE", "BSE", "NFO", "BFO", "CDS", "BCD", "MCX", "INDICES"].map((e) => [e, e] as const);

  return (
    <div class="space-y-3">
      <div class="grid max-w-[900px] grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Name"><input class={INPUT} value={f().name} onInput={(e) => set({ name: e.currentTarget.value })} /></Field>
        <Field label="What happens"><Choose value={f().type} onChange={(v) => set({ type: v })} options={[["simple", "Only tell me"], ["ato", "Place an order (ATO)"]]} /></Field>
        <Field label="Watch exchange"><Choose value={f().exchange} onChange={(v) => set({ exchange: v })} options={EXCHANGES} /></Field>
        <Field label="Watch symbol"><input class={INPUT} value={f().symbol} placeholder="INFY or NIFTY 50" onInput={(e) => set({ symbol: e.currentTarget.value })} /></Field>
        <Field label="Last price is"><Choose value={f().operator} onChange={(v) => set({ operator: v })} options={[[">=", "at or above"], ["<=", "at or below"], [">", "above"], ["<", "below"], ["==", "equal to"]]} /></Field>
        <Field label="Compare with"><Choose value={f().rhs} onChange={(v) => set({ rhs: v })} options={[["constant", "A price"], ["instrument", "Another instrument"]]} /></Field>
        <Show when={f().rhs === "constant"} fallback={<>
          <Field label="Other exchange"><Choose value={f().rExchange} onChange={(v) => set({ rExchange: v })} options={EXCHANGES} /></Field>
          <Field label="Other symbol"><input class={INPUT} value={f().rSymbol} onInput={(e) => set({ rSymbol: e.currentTarget.value })} /></Field>
        </>}>
          <Field label="Price"><input class={INPUT} inputmode="decimal" value={f().value} onInput={(e) => set({ value: e.currentTarget.value })} /></Field>
        </Show>
        <Show when={editing()}><Field label="Status"><Choose value={f().status} onChange={(v) => set({ status: v })} options={[["enabled", "Enabled"], ["disabled", "Disabled"]]} /></Field></Show>
      </div>
      <Show when={f().type === "ato"}>
        <div class="grid max-w-[900px] grid-cols-2 gap-3 rounded-md border border-line bg-raised p-2 sm:grid-cols-4">
          <div class="col-span-2"><Picker picked={order()} onPick={setOrder} label="Order for" /></div>
          <Field label="Side"><Choose value={f().side} onChange={(v) => set({ side: v })} options={[["BUY", "Buy"], ["SELL", "Sell"]]} /></Field>
          <Field label="Product"><Choose value={f().product} onChange={(v) => set({ product: v })} options={[["CNC", "CNC"], ["MIS", "MIS"], ["NRML", "NRML"]]} /></Field>
          <Field label="Order type"><Choose value={f().orderType} onChange={(v) => set({ orderType: v })} options={[["MARKET", "Market"], ["LIMIT", "Limit"]]} /></Field>
          <Field label="Quantity"><input class={INPUT} inputmode="numeric" value={f().quantity} onInput={(e) => set({ quantity: e.currentTarget.value })} /></Field>
          <Show when={f().orderType === "LIMIT"}><Field label="Price"><input class={INPUT} inputmode="decimal" value={f().price} onInput={(e) => set({ price: e.currentTarget.value })} /></Field></Show>
        </div>
      </Show>
      <Problem />
      <div class="flex items-center gap-2">
        <button type="button" class="btn-primary btn-sm" disabled={busy() || !!problem()} onClick={() => (f().type === "ato" ? setReview(true) : save())}>{editing() ? "Save alert" : "Create alert"}</button>
        <Show when={editing()}><button type="button" class="btn-ghost btn-sm" onClick={() => { setEditing(null); setF(EMPTY); }}>Stop editing</button></Show>
        <button type="button" class="btn-ghost btn-sm" disabled={busy()} onClick={load}>Refresh</button>
        <Show when={problem()}><span class="text-[12px] text-muted">{problem()}</span></Show>
      </div>
      <Table rows={list()} empty="No alerts at Zerodha." cols={[column("Name", "name"), ["Watch", (a) => `${a.lhs_exchange}:${a.lhs_tradingsymbol}`],
        ["When", (a) => `${a.operator} ${a.rhs_type === "constant" ? inr(a.rhs_constant) : `${a.rhs_exchange}:${a.rhs_tradingsymbol}`}`], ["Type", (a) => (a.type === "ato" ? "Places order" : "Alert")], column("Status", "status"), column("Rang", "alert_count"),
        ["", (a) => <span class="flex gap-1"><button type="button" class="act" onClick={() => edit(a)}>Edit</button><button type="button" class="act" onClick={() => show(a)}>History</button><button type="button" class="act act-exit" onClick={() => setDrop(a)}>Delete</button></span>]]} />
      <Show when={history()}>
        <div class="sect">History of {history()!.name}</div>
        <Table rows={history()!.rows} empty="It has not rung yet." cols={[column("When", "created_at"), ["Condition", (h) => text(h.condition)], ["Order", (h) => text(h.order_meta)]]} />
      </Show>
      <Show when={review()}>
        <ConfirmDialog title="This alert places an order by itself" action="Create it" onClose={() => setReview(false)} onYes={save}
          body={`When ${f().symbol.toUpperCase()} is ${f().operator} ${f().rhs === "constant" ? f().value : f().rSymbol}, Zerodha sends:\n${f().side} ${f().quantity} ${order()?.symbol} (${f().product}, ${f().orderType}${f().orderType === "LIMIT" ? ` at ${f().price}` : ""}).\n\nIt does this even when Executor is closed.`} />
      </Show>
      <Show when={drop()} keyed>{(a) => <ConfirmDialog title={`Delete alert ${a.name}`} action="Delete" onClose={() => setDrop(null)} onYes={() => remove(a)} body="Zerodha stops watching this price." />}</Show>
    </div>
  );
}
