// A full quote with market depth, and past candles.
import { createSignal, For, Show } from "solid-js";
import { api, inr, type Instr } from "../../api";
import { saveCsv } from "../../csv";
import { Choose, Field, INPUT, Picker, Table, text, useAsk } from "./common";

const day = (back: number) => new Date(Date.now() - back * 86_400_000 + 19_800_000).toISOString().slice(0, 10);

export default function KiteMarket() {
  const { busy, ask, Problem } = useAsk();
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [quote, setQuote] = createSignal<any>(null);
  const [candles, setCandles] = createSignal<any[][] | null>(null);
  const [interval, setIv] = createSignal("day");
  const [from, setFrom] = createSignal(day(30));
  const [to, setTo] = createSignal(day(0));
  const [continuous, setContinuous] = createSignal(false);
  const [oi, setOi] = createSignal(false);
  const name = () => `${inst()!.exchange}:${inst()!.symbol}`;

  const getQuote = () => ask(async () => { setQuote((await api.kite("GET", "/quote", { query: [["i", name()]] }))[name()] ?? null); });
  const getCandles = () => ask(async () => {
    const query: [string, string][] = [["from", `${from()} 00:00:00`], ["to", `${to()} 23:59:59`], ["continuous", continuous() ? "1" : "0"], ["oi", oi() ? "1" : "0"]];
    setCandles((await api.kite("GET", `/instruments/historical/${inst()!.token}/${interval()}`, { query })).candles ?? []);
  });
  const HEAD = () => ["Time", "Open", "High", "Low", "Close", "Volume", ...(oi() ? ["Open interest"] : [])];
  const Figure = (p: { name: string; value: unknown }) => <div><dt>{p.name}</dt><dd class="num">{text(p.value)}</dd></div>;

  return (
    <div class="space-y-3">
      <div class="max-w-[420px]"><Picker picked={inst()} onPick={(i) => { setInst(i); setQuote(null); setCandles(null); }} /></div>
      <Problem />
      <div class="flex flex-wrap items-end gap-3">
        <button type="button" class="btn-primary btn-sm" disabled={!inst() || busy()} onClick={getQuote}>Full quote</button>
        <Field label="Candle"><Choose value={interval()} onChange={setIv} options={["minute", "3minute", "5minute", "10minute", "15minute", "30minute", "60minute", "day"].map((v) => [v, v] as const)} /></Field>
        <Field label="From"><input type="date" class={INPUT} value={from()} onInput={(e) => setFrom(e.currentTarget.value)} /></Field>
        <Field label="To"><input type="date" class={INPUT} value={to()} onInput={(e) => setTo(e.currentTarget.value)} /></Field>
        <label class="flex items-center gap-1.5 pb-1.5 text-[12px]" title="Day candles across expired futures contracts"><input type="checkbox" checked={continuous()} onChange={(e) => setContinuous(e.currentTarget.checked)} />Continuous</label>
        <label class="flex items-center gap-1.5 pb-1.5 text-[12px]"><input type="checkbox" checked={oi()} onChange={(e) => setOi(e.currentTarget.checked)} />Open interest</label>
        <button type="button" class="btn-ghost btn-sm" disabled={!inst() || busy()} onClick={getCandles}>History</button>
      </div>
      <Show when={quote()}>
        <dl class="od-figures">
          <Figure name="Last" value={quote().last_price} /><Figure name="Change" value={quote().net_change} />
          <Figure name="Open" value={quote().ohlc?.open} /><Figure name="High" value={quote().ohlc?.high} /><Figure name="Low" value={quote().ohlc?.low} /><Figure name="Prev. close" value={quote().ohlc?.close} />
          <Figure name="Volume" value={quote().volume} /><Figure name="Average" value={quote().average_price} />
          <Figure name="Open interest" value={quote().oi} /><Figure name="OI high" value={quote().oi_day_high} /><Figure name="OI low" value={quote().oi_day_low} />
          <Figure name="Buy quantity" value={quote().buy_quantity} /><Figure name="Sell quantity" value={quote().sell_quantity} />
          <Figure name="Lower circuit" value={quote().lower_circuit_limit} /><Figure name="Upper circuit" value={quote().upper_circuit_limit} />
          <Figure name="Last trade" value={quote().last_trade_time} />
        </dl>
        <div class="grid max-w-[620px] grid-cols-2 gap-3">
          <For each={["buy", "sell"]}>
            {(side) => (
              <table class="od-table w-full">
                <thead><tr><th>{side === "buy" ? "Bid" : "Offer"}</th><th class="r">Qty</th><th class="r">Orders</th></tr></thead>
                <tbody><For each={quote().depth?.[side] ?? []}>{(d: any) => <tr><td class={`num ${side === "buy" ? "text-buy" : "text-sell"}`}>{inr(d.price)}</td><td class="num r">{d.quantity}</td><td class="num r">{d.orders}</td></tr>}</For></tbody>
              </table>
            )}
          </For>
        </div>
      </Show>
      <Show when={candles()}>
        <button type="button" class="filter-btn" disabled={!candles()!.length} onClick={() => saveCsv(`${inst()!.symbol}-${interval()}`, HEAD(), candles()!)}>Save {candles()!.length} candles as CSV</button>
        <Table rows={candles()!.slice(-300).reverse()} empty="No candles for these dates." cols={HEAD().map((h, i) => [h, (r: any[]) => (i === 0 ? String(r[0]).replace("T", " ").slice(0, 19) : text(r[i]))])} />
      </Show>
    </div>
  );
}
