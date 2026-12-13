import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import Coins from "lucide-solid/icons/coins";
import NotebookPen from "lucide-solid/icons/notebook-pen";
import ReceiptText from "lucide-solid/icons/receipt-text";
import Wallet from "lucide-solid/icons/wallet";
import { api, getAccount, inr, num, sgn } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import { createQuery } from "../query";
import DayReport from "../components/DayReport";
import { useAccounts, useFunds } from "../hooks";
import { Empty, SideTag } from "../components/ui";
import DataGrid, { type Col } from "../components/DataGrid";
import { ProductTag, productWord } from "../components/Tags";
import { Code } from "../components/InstrumentCell";

const EXTRA: [string, string][] = [
  ["utilisedspan", "Span margin"], ["utilisedexposure", "Exposure margin"], ["utilisedoptionpremium", "Option premium"],
  ["collateral", "Collateral"], ["availableintradaypayin", "Intraday pay-in"], ["utilisedpayout", "Payout"],
];

type TradeRow = Awaited<ReturnType<typeof api.trades>>[number];
type HoldRow = Awaited<ReturnType<typeof api.holdings>>["holdings"][number];
const gain = (v: unknown) => (num(v) >= 0 ? "text-up" : "text-down");

const TRADE_COLS: Col<TradeRow>[] = [
  { id: "time", head: "Time", size: 100, value: (x) => String(x.filltime), cell: (x) => <span class="num text-muted">{x().filltime}</span> },
  { id: "side", head: "Side", size: 84, value: (x) => String(x.transactiontype), filter: "set", cell: (x) => <SideTag side={String(x().transactiontype)} /> },
  { id: "product", head: "Product", size: 104, value: (x) => String(x.producttype), filter: "set", word: productWord, cell: (x) => <ProductTag p={String(x().producttype)} /> },
  { id: "instrument", head: "Instrument", size: 260, value: (x) => String(x.tradingsymbol), filter: "set", cell: (x) => <Code symbol={String(x().tradingsymbol)} /> },
  { id: "qty", head: "Qty", size: 100, align: "right", value: (x) => num(x.fillsize), filter: "range", cell: (x) => <>{x().fillsize}</> },
  { id: "price", head: "Price", size: 120, align: "right", value: (x) => num(x.fillprice), cell: (x) => <>{inr(num(x().fillprice))}</> },
  { id: "value", head: "Value", size: 140, align: "right", value: (x) => num(x.tradevalue), filter: "range", cell: (x) => <span class="text-muted">{inr(num(x().tradevalue))}</span> },
];
const HOLD_COLS: Col<HoldRow>[] = [
  { id: "instrument", head: "Instrument", size: 260, value: (h) => h.tradingsymbol, cell: (h) => <span class="num font-medium">{h().tradingsymbol}</span> },
  { id: "qty", head: "Qty", size: 100, align: "right", value: (h) => num(h.quantity), filter: "range", cell: (h) => <>{h().quantity}</> },
  { id: "avg", head: "Avg price", size: 130, align: "right", value: (h) => num(h.averageprice), cell: (h) => <span class="text-muted">{inr(num(h().averageprice))}</span> },
  { id: "ltp", head: "LTP", size: 130, align: "right", value: (h) => num(h.ltp), cell: (h) => <>{inr(num(h().ltp))}</> },
  { id: "pnl", head: "P&L", size: 140, align: "right", value: (h) => num(h.profitandloss), filter: "range", cell: (h) => <span class={gain(h().profitandloss)}>{sgn(num(h().profitandloss))}</span> },
  { id: "pct", head: "%", size: 100, align: "right", value: (h) => num(h.pnlpercentage), cell: (h) => <span class={gain(h().profitandloss)}>{num(h().pnlpercentage).toFixed(2)}%</span> },
];

/** One line of the funds statement. */
function Line(props: { label: string; tip?: string; value: string; tone?: string }) {
  return (
    <div class="ledger-line" title={props.tip}>
      <dt>{props.label}</dt>
      <dd class={`num ${props.tone ?? ""}`}>{props.value}</dd>
    </div>
  );
}

export default function AccountPage() {
  const app = useApp();
  const funds = useFunds();
  const accounts = useAccounts();
  const who = () => (accounts.data ?? []).find((a) => a.id === getAccount()) ?? (accounts.data ?? []).find((a) => a.id === "main");
  const [tab, setTab] = createSignal<"trades" | "holdings">("trades");
  const [report, setReport] = createSignal(false);
  const shown = useShown();
  const trades = createQuery(() => ({ queryKey: ["trades"], queryFn: api.trades, subscribed: shown(), enabled: app.loggedIn && tab() === "trades", refetchInterval: 5000, retry: false }));
  const hold = createQuery(() => ({ queryKey: ["holdings"], queryFn: api.holdings, subscribed: shown(), enabled: app.loggedIn && tab() === "holdings", refetchInterval: 15000, retry: false }));
  for (const q of [funds, trades, hold]) createEffect(() => { const e = q.error; if (e) untrack(() => app.fail(e)); });
  const f = () => funds.data;
  const t = () => hold.data?.totalholding;
  const money = (v?: number) => (v === undefined ? "-" : inr(v));
  const share = () => { const x = f(); return x && x.used + x.cash > 0 ? Math.min(100, (x.used / (x.used + x.cash)) * 100) : 0; };
  const newest = createMemo(() => [...(trades.data ?? [])].reverse());
  const tradeId = (x: TradeRow) => `${x.filltime}|${x.tradingsymbol}|${x.transactiontype}|${x.fillsize}|${x.fillprice}|${trades.data?.indexOf(x)}`;

  return (
    <div class="page flex h-full flex-col gap-1.5 overflow-y-auto p-1.5">
      <Show when={report()}><DayReport onClose={() => setReport(false)} /></Show>
      <section class="panel shrink-0">
        <header class="pane-strip">
          <h2 class="pane-tab"><Wallet size={14} />Funds</h2>
          <span class="truncate text-[12px] text-muted">{who()?.label ?? "Main account"}{app.session?.client ? ` · ${app.session.client}` : ""}</span>
          <div class="flex-1" />
          <button type="button" class="filter-btn" disabled={!app.loggedIn} title="Today on one page, with a note to yourself" onClick={() => setReport(true)}><NotebookPen size={13} />Day report</button>
        </header>
        <dl class="ledger">
          <Line label="Available cash" tip="Cash you can trade with now" value={money(f()?.cash)} />
          <Line label="Margin used" tip="Blocked by positions and orders" value={money(f()?.used)} />
          <Line label="Margin in use" value={f() ? `${share().toFixed(1)}%` : "-"} />
          <Line label="Net balance" tip="Total funds with the broker" value={money(f()?.net)} />
          <Line label="Day MTM" tip="Today's profit or loss" value={f() ? sgn(f()!.m2m) : "-"} tone={f() ? (f()!.m2m >= 0 ? "text-up" : "text-down") : ""} />
          <Show when={f()}><For each={EXTRA}>{([k, l]) => <Line label={l} value={inr(num(f()!.raw[k]))} tone={num(f()!.raw[k]) === 0 ? "!text-faint" : ""} />}</For></Show>
        </dl>
      </section>

      <section class="panel flex min-h-[320px] flex-1 flex-col overflow-hidden">
        <header class="pane-strip">
          <div class="pane-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab() === "trades"} class="pane-tab" onClick={() => setTab("trades")}><ReceiptText size={14} />Trades today<Show when={trades.data}><span class="count quiet">{trades.data!.length}</span></Show></button>
            <button type="button" role="tab" aria-selected={tab() === "holdings"} class="pane-tab" onClick={() => setTab("holdings")}><Coins size={14} />Holdings<Show when={hold.data}><span class="count quiet">{hold.data!.holdings.length}</span></Show></button>
          </div>
          <div class="flex-1" />
          <Show when={tab() === "holdings" && t()?.totalholdingvalue !== undefined}>
            <span class="num money-line truncate text-[12px] text-muted">Value <b class="text-bright">{inr(num(t()!.totalholdingvalue))}</b> · Invested <b class="text-bright">{inr(num(t()!.totalinvvalue))}</b> · P&amp;L <b class={num(t()!.totalprofitandloss) >= 0 ? "text-up" : "text-down"}>{sgn(num(t()!.totalprofitandloss))} ({num(t()!.totalpnlpercentage).toFixed(2)}%)</b></span>
          </Show>
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto">
          <Show when={app.loggedIn} fallback={<Empty>Log in to see this.</Empty>}>
            <Show when={tab() === "trades"} fallback={
              <Show when={hold.data?.holdings.length} fallback={<Empty>{hold.isLoading ? "Loading..." : "No holdings."}</Empty>}>
                <DataGrid id="holdings" rows={hold.data!.holdings} cols={HOLD_COLS} density="compact" empty="No holdings." rowId={(h) => h.tradingsymbol} />
              </Show>
            }>
              <Show when={trades.data?.length} fallback={<Empty>{trades.isLoading ? "Loading..." : "No trades today."}</Empty>}>
                <DataGrid id="trades" rows={newest()} cols={TRADE_COLS} density="compact" empty="No trades today." rowId={tradeId}
                  rowClass={(x) => (x.transactiontype === "BUY" ? "leg-buy" : "leg-sell")} />
              </Show>
            </Show>
          </Show>
        </div>
      </section>
    </div>
  );
}
