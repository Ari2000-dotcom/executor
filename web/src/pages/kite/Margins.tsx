// Funds by segment, the margin a set of orders would need together, and what today's orders cost in charges.
import { createSignal, For, Show } from "solid-js";
import { api, inr, num, type Instr } from "../../api";
import { Choose, column, Field, INPUT, Picker, Table, useAsk } from "./common";

type Line = { exchange: string; tradingsymbol: string; transaction_type: string; variety: string; product: string; order_type: string; quantity: number; price: number; trigger_price: number };

export default function KiteMargins() {
  const { busy, ask, Problem } = useAsk();
  const [funds, setFunds] = createSignal<any>(null);
  const [profile, setProfile] = createSignal<any>(null);
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [side, setSide] = createSignal("SELL");
  const [product, setProduct] = createSignal("NRML");
  const [qty, setQty] = createSignal("");
  const [lines, setLines] = createSignal<Line[]>([]);
  const [positions, setPositions] = createSignal(true);
  const [basket, setBasket] = createSignal<any>(null);
  const [charges, setCharges] = createSignal<any[] | null>(null);
  ask(async () => { setFunds(await api.kite("GET", "/user/margins")); setProfile(await api.kite("GET", "/user/profile")); });

  const add = () => {
    const i = inst();
    if (!i || !(num(qty()) >= 1)) return;
    setLines((l) => [...l, { exchange: i.exchange, tradingsymbol: i.symbol, transaction_type: side(), variety: "regular", product: product(), order_type: "MARKET", quantity: num(qty()), price: 0, trigger_price: 0 }]);
    setBasket(null);
  };
  const work = () => ask(async () => { setBasket(await api.kite("POST", "/margins/basket", { query: [["consider_positions", String(positions())]], json: lines() })); });
  const bill = () => ask(async () => {
    const done = ((await api.kite<any[]>("GET", "/orders")) ?? []).filter((o) => o.status === "COMPLETE" && o.average_price > 0);
    const body = done.map((o) => ({ order_id: o.order_id, exchange: o.exchange, tradingsymbol: o.tradingsymbol, transaction_type: o.transaction_type, variety: o.variety, product: o.product, order_type: o.order_type, quantity: o.filled_quantity, average_price: o.average_price }));
    setCharges(body.length ? await api.kite<any[]>("POST", "/charges/orders", { json: body }) : []);
  });
  const total = () => (charges() ?? []).reduce((s, c) => s + num(c.charges?.total), 0);

  return (
    <div class="space-y-3">
      <Show when={profile()}><p class="text-[12px] text-muted">{profile().user_name} · {profile().user_id} · {(profile().exchanges ?? []).join(", ")}</p></Show>
      <Show when={funds()}>
        <For each={["equity", "commodity"]}>
          {(seg) => (
            <dl class="od-figures">
              <div><dt>{seg} net</dt><dd class="num">{inr(funds()[seg]?.net)}</dd></div>
              <div><dt>Cash</dt><dd class="num">{inr(funds()[seg]?.available?.cash)}</dd></div>
              <div><dt>Live balance</dt><dd class="num">{inr(funds()[seg]?.available?.live_balance)}</dd></div>
              <div><dt>Used</dt><dd class="num">{inr(funds()[seg]?.utilised?.debits)}</dd></div>
              <div><dt>Collateral</dt><dd class="num">{inr(funds()[seg]?.available?.collateral)}</dd></div>
            </dl>
          )}
        </For>
      </Show>
      <div class="sect">Margin for several orders together</div>
      <div class="grid max-w-[760px] grid-cols-2 items-end gap-3 sm:grid-cols-5">
        <div class="col-span-2"><Picker picked={inst()} onPick={setInst} /></div>
        <Field label="Side"><Choose value={side()} onChange={setSide} options={[["BUY", "Buy"], ["SELL", "Sell"]]} /></Field>
        <Field label="Product"><Choose value={product()} onChange={setProduct} options={[["NRML", "NRML"], ["MIS", "MIS"], ["CNC", "CNC"]]} /></Field>
        <Field label="Quantity"><input class={INPUT} inputmode="numeric" value={qty()} onInput={(e) => setQty(e.currentTarget.value)} /></Field>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <button type="button" class="btn-ghost btn-sm" disabled={!inst() || !(num(qty()) >= 1)} onClick={add}>Add line</button>
        <label class="flex items-center gap-1.5 text-[12px]"><input type="checkbox" checked={positions()} onChange={(e) => setPositions(e.currentTarget.checked)} />Count my positions</label>
        <button type="button" class="btn-primary btn-sm" disabled={!lines().length || busy()} onClick={work}>Work out margin</button>
        <Show when={lines().length}><button type="button" class="link text-[12px]" onClick={() => { setLines([]); setBasket(null); }}>Clear</button></Show>
      </div>
      <Show when={lines().length}><Table rows={lines()} empty="" cols={[column("Side", "transaction_type"), column("Symbol", "tradingsymbol"), column("Product", "product"), column("Qty", "quantity")]} /></Show>
      <Show when={basket()}><p class="text-[13px]">Needed to send them: <b class="num">Rs {inr(basket().initial?.total)}</b> · once all are in: <b class="num">Rs {inr(basket().final?.total)}</b></p></Show>
      <Problem />
      <div class="flex items-center gap-3">
        <button type="button" class="btn-ghost btn-sm" disabled={busy()} onClick={bill}>Charges on today's orders</button>
        <Show when={charges()}><span class="text-[13px]">Total <b class="num">Rs {inr(total())}</b></span></Show>
      </div>
      <Show when={charges()}>
        <Table rows={charges()!} empty="No completed order today." cols={[column("Side", "transaction_type"), column("Symbol", "tradingsymbol"), column("Qty", "quantity"), column("Price", "price"),
          ["STT / CTT", (c) => inr(c.charges?.transaction_tax)], ["Exchange", (c) => inr(c.charges?.exchange_turnover_charge)], ["Brokerage", (c) => inr(c.charges?.brokerage)], ["GST", (c) => inr(c.charges?.gst?.total)], ["Stamp", (c) => inr(c.charges?.stamp_duty)], ["SEBI", (c) => inr(c.charges?.sebi_turnover_charge)], ["Total", (c) => inr(c.charges?.total)]]} />
      </Show>
    </div>
  );
}
