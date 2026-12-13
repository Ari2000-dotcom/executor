// Every stage an order went through, and the trades that filled it.
import { createSignal, Show } from "solid-js";
import { api } from "../../api";
import { column, Table, useAsk } from "./common";

export default function KiteHistory() {
  const { busy, ask, Problem } = useAsk();
  const [orders, setOrders] = createSignal<any[]>([]);
  const [one, setOne] = createSignal<{ id: string; stages: any[]; trades: any[] } | null>(null);
  const load = () => ask(async () => { setOrders(((await api.kite<any[]>("GET", "/orders")) ?? []).reverse()); });
  load();
  const open = (id: string) => ask(async () => {
    setOne({ id, stages: await api.kite<any[]>("GET", `/orders/${id}`), trades: await api.kite<any[]>("GET", `/orders/${id}/trades`) });
  });
  return (
    <div class="space-y-3">
      <button type="button" class="btn-ghost btn-sm" disabled={busy()} onClick={load}>Refresh</button>
      <Problem />
      <Table rows={orders()} empty="No orders today." cols={[column("Time", "order_timestamp"), column("Side", "transaction_type"), column("Symbol", "tradingsymbol"), column("Variety", "variety"), column("Qty", "quantity"), column("Status", "status"),
        ["", (o) => <button type="button" class="act" onClick={() => open(o.order_id)}>Trail</button>]]} />
      <Show when={one()}>
        <div class="sect">Order {one()!.id}: stages</div>
        <Table rows={one()!.stages} empty="No history." cols={[column("Time", "order_timestamp"), column("Status", "status"), column("Qty", "quantity"), column("Filled", "filled_quantity"), column("Price", "price"), column("Trigger", "trigger_price"), column("Message", "status_message")]} />
        <div class="sect">Trades</div>
        <Table rows={one()!.trades} empty="Nothing has filled." cols={[column("Time", "fill_timestamp"), column("Trade", "trade_id"), column("Qty", "quantity"), column("Price", "average_price")]} />
      </Show>
    </div>
  );
}
