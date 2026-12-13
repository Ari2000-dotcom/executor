// What Kotak Neo offers beyond the screens shared with the other brokers. All of it only reads.
// https://github.com/Kotak-Neo/Kotak-Neo/tree/main/docs
import { createSignal, For, Show } from "solid-js";
import { api, inr, type Instr } from "../api";
import { saveCsv } from "../csv";
import { useApp } from "../store";
import { Empty } from "../components/ui";
import { Choose, column, Field, INPUT, Picker, Table, text, useAsk } from "./kite/common";

const SEG: Record<string, string> = { NSE: "nse_cm", BSE: "bse_cm", NFO: "nse_fo", BFO: "bse_fo", MCX: "mcx_fo", CDS: "cde_fo", NCO: "nse_com" };
const day = (back: number) => new Date(Date.now() - back * 86_400_000 + 19_800_000).toISOString().slice(0, 10);
const TABS = [["quote", "Quote and history"], ["chain", "Option chain"], ["trail", "Order trail"]] as const;

function Market() {
  const { busy, ask, Problem } = useAsk();
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [quote, setQuote] = createSignal<any>(null);
  const [candles, setCandles] = createSignal<any[][] | null>(null);
  const [iv, setIv] = createSignal("D");
  const [from, setFrom] = createSignal(day(30));
  const [to, setTo] = createSignal(day(0));
  const name = () => `${SEG[inst()!.exchange]}|${inst()!.token}`;
  const getQuote = () => ask(async () => { setQuote((await api.kotak<any[]>(`/script-details/1.0/quotes/neosymbol/${name()}/all`))[0] ?? null); });
  const getCandles = () => ask(async () => {
    const d = await api.kotak("/market-data/1.0/historical/details", [["neosymbol", name()], ["fromdate", from()], ["todate", to()], ["interval", iv()]]);
    setCandles(d.data?.candles ?? []);
  });
  const HEAD = ["Time", "Open", "High", "Low", "Close", "Volume", "Open interest"];
  const Figure = (p: { name: string; value: unknown }) => <div><dt>{p.name}</dt><dd class="num">{text(p.value)}</dd></div>;
  return (
    <div class="space-y-3">
      <div class="max-w-[420px]"><Picker picked={inst()} onPick={(i) => { setInst(i); setQuote(null); setCandles(null); }} /></div>
      <Problem />
      <div class="flex flex-wrap items-end gap-3">
        <button type="button" class="btn-primary btn-sm" disabled={!inst() || busy()} onClick={getQuote}>Full quote</button>
        <Field label="Candle"><Choose value={iv()} onChange={setIv} options={["1min", "3min", "5min", "10min", "15min", "30min", "60min", "D", "W"].map((v) => [v, v] as const)} /></Field>
        <Field label="From"><input type="date" class={INPUT} value={from()} onInput={(e) => setFrom(e.currentTarget.value)} /></Field>
        <Field label="To"><input type="date" class={INPUT} value={to()} onInput={(e) => setTo(e.currentTarget.value)} /></Field>
        <button type="button" class="btn-ghost btn-sm" disabled={!inst() || busy()} onClick={getCandles} title="Kotak gives at most 30 days of minute candles and 180 days of daily ones">History</button>
      </div>
      <Show when={quote()}>
        <dl class="od-figures">
          <Figure name="Last" value={quote().ltp} /><Figure name="Change" value={quote().change} /><Figure name="Change %" value={quote().per_change} />
          <Figure name="Open" value={quote().ohlc?.open} /><Figure name="High" value={quote().ohlc?.high} /><Figure name="Low" value={quote().ohlc?.low} /><Figure name="Prev. close" value={quote().ohlc?.close} />
          <Figure name="Volume" value={quote().last_volume} /><Figure name="Buy quantity" value={quote().total_buy} /><Figure name="Sell quantity" value={quote().total_sell} />
          <Figure name="52 week high" value={quote().year_high} /><Figure name="52 week low" value={quote().year_low} />
        </dl>
        <div class="grid max-w-[620px] grid-cols-2 gap-3">
          <For each={["buy", "sell"]}>
            {(side) => (
              <table class="od-table w-full">
                <thead><tr><th>{side === "buy" ? "Bid" : "Offer"}</th><th class="r">Qty</th><th class="r">Orders</th></tr></thead>
                <tbody><For each={quote().depth?.[side] ?? []}>{(d: any) => <tr><td class={`num ${side === "buy" ? "text-buy" : "text-sell"}`}>{inr(Number(d.price))}</td><td class="num r">{d.quantity}</td><td class="num r">{d.orders}</td></tr>}</For></tbody>
              </table>
            )}
          </For>
        </div>
      </Show>
      <Show when={candles()}>
        <button type="button" class="filter-btn" disabled={!candles()!.length} onClick={() => saveCsv(`${inst()!.symbol}-${iv()}`, HEAD, candles()!)}>Save {candles()!.length} candles as CSV</button>
        <Table rows={candles()!.slice(-300).reverse()} empty="No candles for these dates." cols={HEAD.map((h, i) => [h, (r: any[]) => (i === 0 ? String(r[0]).replace("T", " ").slice(0, 19) : text(r[i]))])} />
      </Show>
    </div>
  );
}

function Chain() {
  const { busy, ask, Problem } = useAsk();
  const [exchange, setExchange] = createSignal("nse_fo");
  const [under, setUnder] = createSignal("NIFTY");
  const [kind, setKind] = createSignal("option");
  const [expiries, setExpiries] = createSignal<string[]>([]);
  const [expiry, setExpiry] = createSignal("");
  const [chain, setChain] = createSignal<any>(null);
  const list = (v: any): any[] => (Array.isArray(v) ? v : []);
  const loadExpiries = () => ask(async () => {
    const d = await api.kotak("/market-data/1.0/watchlist/expiries", [["underlying", under().trim().toUpperCase()], ["exchange", exchange()], ["instrument_type", kind()]]);
    const found = list(d.data?.expiries ?? d.data ?? d.expiries);
    setExpiries(found); setExpiry(found[0] ?? ""); setChain(null);
  });
  const load = () => ask(async () => {
    const q: [string, string][] = [["exchange", exchange()], ["underlying", under().trim().toUpperCase()], ["instrument_type", kind()]];
    if (expiry()) q.push(["expiry", expiry()]);
    const d = await api.kotak("/market-data/1.0/watchlist/option-chain", q);
    setChain(d.data ?? d);
  });
  /** whatever list the reply holds: calls, puts and futures, each row as Kotak named its fields */
  const sections = () => Object.entries(chain() ?? {}).filter(([, v]) => Array.isArray(v) && v.length && typeof v[0] === "object") as [string, any[]][];
  return (
    <div class="space-y-3">
      <div class="flex flex-wrap items-end gap-3">
        <Field label="Exchange"><Choose value={exchange()} onChange={setExchange} options={[["nse_fo", "NSE F&O"], ["bse_fo", "BSE F&O"], ["mcx_fo", "MCX"]]} /></Field>
        <Field label="Underlying"><input class={INPUT} value={under()} onInput={(e) => setUnder(e.currentTarget.value)} /></Field>
        <Field label="Kind"><Choose value={kind()} onChange={setKind} options={[["option", "Options"], ["fut", "Futures"]]} /></Field>
        <button type="button" class="btn-ghost btn-sm" disabled={busy() || !under()} onClick={loadExpiries}>Expiries</button>
        <Show when={expiries().length}><Field label="Expiry"><Choose value={expiry()} onChange={setExpiry} options={expiries().map((e) => [e, e] as const)} /></Field></Show>
        <button type="button" class="btn-primary btn-sm" disabled={busy() || !under()} onClick={load}>Show chain</button>
      </div>
      <Problem />
      <For each={sections()}>
        {([title, rows]) => (
          <>
            <div class="sect">{title}</div>
            <Table rows={rows} empty="" cols={Object.keys(rows[0]).slice(0, 10).map((k) => column(k.replace(/_/g, " "), k))} />
          </>
        )}
      </For>
      <Show when={chain() && !sections().length}><Empty>Kotak sent no rows for this underlying.</Empty></Show>
    </div>
  );
}

function Trail() {
  const { busy, ask, Problem } = useAsk();
  const [id, setId] = createSignal("");
  const [stages, setStages] = createSignal<any[] | null>(null);
  const load = () => ask(async () => { setStages((await api.kotakHistory(id().trim())) ?? []); });
  return (
    <div class="space-y-3">
      <p class="text-[13px] text-muted">The order number is in the tooltip of each row on the Orders page.</p>
      <div class="flex max-w-[420px] gap-2">
        <input class={INPUT} value={id()} placeholder="Order number" aria-label="Order number" onInput={(e) => setId(e.currentTarget.value)} />
        <button type="button" class="btn-primary btn-sm whitespace-nowrap" disabled={busy() || !id().trim()} onClick={load}>Show trail</button>
      </div>
      <Problem />
      <Show when={stages()}>
        <Table rows={stages()!} empty="No history." cols={[column("Time", "flDtTm"), column("Status", "ordSt"), column("Qty", "qty"), column("Price", "prc"), column("Average", "avgPrc"), column("Reason", "rejRsn")]} />
      </Show>
    </div>
  );
}

export default function KotakPage() {
  const app = useApp();
  const [tab, setTab] = createSignal<(typeof TABS)[number][0]>("quote");
  return (
    <div class="page flex min-h-full flex-col p-1.5">
      <section class="panel flex flex-col">
        <header class="pane-strip">
          <div class="pane-tabs" role="tablist">
            <For each={TABS}>{([id, label]) => <button type="button" role="tab" aria-selected={tab() === id} class="pane-tab" onClick={() => setTab(id)}>{label}</button>}</For>
          </div>
        </header>
        <div class="p-3">
          <Show when={app.loggedIn} fallback={<Empty>Log in to Kotak Neo to use these.</Empty>}>
            <Show when={tab() === "quote"}><Market /></Show>
            <Show when={tab() === "chain"}><Chain /></Show>
            <Show when={tab() === "trail"}><Trail /></Show>
          </Show>
        </div>
      </section>
    </div>
  );
}
