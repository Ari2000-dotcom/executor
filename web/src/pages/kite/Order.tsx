// The order varieties and settings the main ticket does not have: iceberg, auction, cover, AMO, TTL, MTF,
// market protection and Zerodha's own slicing.
import { createEffect, createSignal, Show } from "solid-js";
import { api, inr, num, type Instr } from "../../api";
import { useApp } from "../../store";
import { queryClient as qc } from "../../query";
import { blocked } from "../../guards";
import { ConfirmDialog } from "../../components/Dialogs";
import { Choose, Field, INPUT, Picker, useAsk } from "./common";

export type Preset = { symbol: string; exchange: string; quantity: string; auction: string };

export default function KiteOrder(props: { preset: Preset | null }) {
  const app = useApp();
  const { busy, ask, Problem } = useAsk();
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [o, setO] = createSignal({ variety: "regular", side: "BUY", product: "CNC", type: "LIMIT", validity: "DAY", quantity: "", price: "", trigger: "", disclosed: "", legs: "2", ttl: "1", auction: "", protection: "-1", tag: "", slice: false });
  const set = (p: Partial<ReturnType<typeof o>>) => setO((x) => ({ ...x, ...p }));
  const [review, setReview] = createSignal<[string, string][] | null>(null);
  const [result, setResult] = createSignal<string[]>([]);

  createEffect(() => {
    const p = props.preset;
    if (!p) return;
    set({ variety: "auction", side: "SELL", product: "CNC", type: "LIMIT", quantity: p.quantity, auction: p.auction });
    api.search(p.symbol).then((found) => setInst(found.find((i) => i.symbol === p.symbol && i.exchange === p.exchange) ?? null)).catch(() => {});
  });

  const priced = () => o().type === "LIMIT" || o().type === "SL";
  const triggered = () => o().type === "SL" || o().type === "SL-M" || o().variety === "co";
  const marketLike = () => o().type === "MARKET" || o().type === "SL-M";

  const problem = () => {
    const x = o(), i = inst(), q = num(x.quantity);
    if (!i) return "Pick the instrument.";
    if (!(q >= 1) || !Number.isInteger(q)) return "Enter the quantity.";
    if (i.lot > 1 && q % i.lot !== 0) return `Quantity must be whole lots of ${i.lot}.`;
    if (priced() && !(num(x.price) > 0)) return "Enter the price.";
    if (triggered() && !(num(x.trigger) > 0)) return "Enter the trigger price.";
    if (x.validity === "TTL" && !(num(x.ttl) >= 1)) return "Enter how many minutes the order lives.";
    if (x.variety === "iceberg" && !(num(x.legs) >= 2 && num(x.legs) <= 50)) return "An iceberg order has 2 to 50 legs.";
    if (x.variety === "auction" && !x.auction) return "Enter the auction number.";
    return null;
  };

  const build = () => {
    const x = o(), i = inst()!;
    const form: [string, string][] = [["tradingsymbol", i.symbol], ["exchange", i.exchange], ["transaction_type", x.side], ["order_type", x.type], ["quantity", x.quantity], ["product", x.product], ["validity", x.validity]];
    if (priced()) form.push(["price", x.price]);
    if (triggered()) form.push(["trigger_price", x.trigger]);
    if (x.disclosed) form.push(["disclosed_quantity", x.disclosed]);
    if (x.validity === "TTL") form.push(["validity_ttl", x.ttl]);
    if (x.variety === "iceberg") form.push(["iceberg_legs", x.legs], ["iceberg_quantity", String(Math.ceil(num(x.quantity) / num(x.legs)))]);
    if (x.variety === "auction") form.push(["auction_number", x.auction]);
    if (marketLike() && x.protection) form.push(["market_protection", x.protection]);
    if (x.slice) form.push(["autoslice", "true"]);
    if (x.tag) form.push(["tag", x.tag.replace(/[^A-Za-z0-9]/g, "").slice(0, 20)]);
    return form;
  };

  const next = () => {
    const stop = blocked(num(o().quantity) / (inst()!.lot || 1));
    if (stop) return app.notify({ level: "error", cat: "risk", title: "Blocked by your own limit", message: stop }, true);
    setResult([]); setReview(build());
  };
  const send = (form: [string, string][]) => ask(async () => {
    const d = await api.kite<{ order_id: string; children?: { order_id?: string; error?: { message: string } }[] }>("POST", `/orders/${o().variety}`, { form });
    const lines = [`Order ${d.order_id}`, ...(d.children ?? []).map((c) => (c.order_id ? `Slice ${c.order_id}` : `Slice NOT sent: ${c.error?.message}`))];
    setResult(lines);
    app.notify({ level: (d.children ?? []).some((c) => c.error) ? "warn" : "ok", cat: "order", title: "Order sent to Zerodha", message: lines.join("\n") }, true);
    app.refresh(); qc.invalidateQueries({ queryKey: ["book"] });
  });

  return (
    <div class="max-w-[760px] space-y-3">
      <p class="text-[12px] text-muted">No stop loss is added automatically to an order sent from here. Check it on the Orders page afterwards.</p>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Field label="Order variety"><Choose value={o().variety} onChange={(v) => set({ variety: v, ...(v === "co" ? { product: "MIS", type: "MARKET" } : {}) })} options={[["regular", "Regular"], ["amo", "After market (AMO)"], ["iceberg", "Iceberg"], ["auction", "Auction"], ["co", "Cover order (CO)"]]} /></Field>
        <Field label="Side"><Choose value={o().side} onChange={(v) => set({ side: v })} options={[["BUY", "Buy"], ["SELL", "Sell"]]} /></Field>
        <div class="col-span-2"><Picker picked={inst()} onPick={setInst} /></div>
        <Field label="Product"><Choose value={o().product} onChange={(v) => set({ product: v })} options={[["CNC", "CNC (delivery)"], ["MIS", "MIS (intraday)"], ["NRML", "NRML (carry forward)"], ["MTF", "MTF (margin funding)"]]} /></Field>
        <Field label="Order type"><Choose value={o().type} onChange={(v) => set({ type: v })} options={[["MARKET", "Market"], ["LIMIT", "Limit"], ["SL", "Stop loss limit"], ["SL-M", "Stop loss market"]]} /></Field>
        <Field label="Validity"><Choose value={o().validity} onChange={(v) => set({ validity: v })} options={[["DAY", "Day"], ["IOC", "Immediate or cancel"], ["TTL", "Minutes (TTL)"]]} /></Field>
        <Field label={inst() && inst()!.lot > 1 ? `Quantity (lot ${inst()!.lot})` : "Quantity"}><input class={INPUT} inputmode="numeric" value={o().quantity} onInput={(e) => set({ quantity: e.currentTarget.value })} /></Field>
        <Show when={priced()}><Field label="Price"><input class={INPUT} inputmode="decimal" value={o().price} onInput={(e) => set({ price: e.currentTarget.value })} /></Field></Show>
        <Show when={triggered()}><Field label="Trigger price"><input class={INPUT} inputmode="decimal" value={o().trigger} onInput={(e) => set({ trigger: e.currentTarget.value })} /></Field></Show>
        <Show when={o().validity === "TTL"}><Field label="Minutes"><input class={INPUT} inputmode="numeric" value={o().ttl} onInput={(e) => set({ ttl: e.currentTarget.value })} /></Field></Show>
        <Show when={o().variety === "iceberg"}><Field label="Iceberg legs"><input class={INPUT} inputmode="numeric" value={o().legs} onInput={(e) => set({ legs: e.currentTarget.value })} /></Field></Show>
        <Show when={o().variety === "auction"}><Field label="Auction number"><input class={INPUT} value={o().auction} onInput={(e) => set({ auction: e.currentTarget.value })} /></Field></Show>
        <Show when={marketLike()}><Field label="Market protection % (-1 auto)"><input class={INPUT} value={o().protection} onInput={(e) => set({ protection: e.currentTarget.value })} /></Field></Show>
        <Field label="Disclosed quantity"><input class={INPUT} inputmode="numeric" value={o().disclosed} placeholder="Shares only" onInput={(e) => set({ disclosed: e.currentTarget.value })} /></Field>
        <Field label="Tag"><input class={INPUT} maxlength={20} value={o().tag} onInput={(e) => set({ tag: e.currentTarget.value })} /></Field>
      </div>
      <label class="flex cursor-pointer items-center gap-2 text-[13px]">
        <input type="checkbox" checked={o().slice} onChange={(e) => set({ slice: e.currentTarget.checked })} />
        Let Zerodha split a quantity above the exchange limit (at most 10 orders)
      </label>
      <Problem />
      <div class="flex items-center gap-3">
        <button type="button" class={o().side === "BUY" ? "btn-buy" : "btn-sell"} disabled={busy() || !!problem()} onClick={next}>{busy() ? "Sending..." : `Review ${o().side === "BUY" ? "buy" : "sell"}`}</button>
        <Show when={problem()}><span class="text-[12px] text-muted">{problem()}</span></Show>
      </div>
      <Show when={result().length}><div class="rounded-md border border-line-strong bg-field px-3 py-2 text-[13px] whitespace-pre-line">{result().join("\n")}</div></Show>
      <Show when={review()} keyed>
        {(form) => (
          <ConfirmDialog tone={o().side === "BUY" ? "buy" : "sell"} title={`${o().side === "BUY" ? "Buy" : "Sell"} ${inst()?.symbol}`} action="Send to exchange" onClose={() => setReview(null)} onYes={() => send(form)}
            body={`${o().variety.toUpperCase()} order\n${form.filter(([k]) => k !== "tradingsymbol").map(([k, v]) => `${k.replace(/_/g, " ")}: ${k.includes("price") ? inr(num(v)) : v}`).join("\n")}\n\nThis goes straight to Zerodha.`} />
        )}
      </Show>
    </div>
  );
}
