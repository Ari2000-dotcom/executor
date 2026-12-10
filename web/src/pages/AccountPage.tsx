import { useEffect, useState } from "react";
import { Coins, ReceiptText, Wallet } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api, getAccount, inr, num, sgn } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import DayReport from "../components/DayReport";
import { NotebookPen } from "lucide-react";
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
  { id: "time", head: "Time", size: 100, value: (x) => String(x.filltime), cell: (x) => <span className="num text-muted">{x.filltime}</span> },
  { id: "side", head: "Side", size: 84, value: (x) => String(x.transactiontype), filter: "set", cell: (x) => <SideTag side={String(x.transactiontype)} /> },
  { id: "product", head: "Product", size: 104, value: (x) => String(x.producttype), filter: "set", word: productWord, cell: (x) => <ProductTag p={String(x.producttype)} /> },
  { id: "instrument", head: "Instrument", size: 260, value: (x) => String(x.tradingsymbol), filter: "set", cell: (x) => <Code symbol={String(x.tradingsymbol)} /> },
  { id: "qty", head: "Qty", size: 100, align: "right", value: (x) => num(x.fillsize), filter: "range", cell: (x) => x.fillsize },
  { id: "price", head: "Price", size: 120, align: "right", value: (x) => num(x.fillprice), cell: (x) => inr(num(x.fillprice)) },
  { id: "value", head: "Value", size: 140, align: "right", value: (x) => num(x.tradevalue), filter: "range", cell: (x) => <span className="text-muted">{inr(num(x.tradevalue))}</span> },
];
const HOLD_COLS: Col<HoldRow>[] = [
  { id: "instrument", head: "Instrument", size: 260, value: (h) => h.tradingsymbol, cell: (h) => <span className="num font-medium">{h.tradingsymbol}</span> },
  { id: "qty", head: "Qty", size: 100, align: "right", value: (h) => num(h.quantity), filter: "range", cell: (h) => h.quantity },
  { id: "avg", head: "Avg price", size: 130, align: "right", value: (h) => num(h.averageprice), cell: (h) => <span className="text-muted">{inr(num(h.averageprice))}</span> },
  { id: "ltp", head: "LTP", size: 130, align: "right", value: (h) => num(h.ltp), cell: (h) => inr(num(h.ltp)) },
  { id: "pnl", head: "P&L", size: 140, align: "right", value: (h) => num(h.profitandloss), filter: "range", cell: (h) => <span className={gain(h.profitandloss)}>{sgn(num(h.profitandloss))}</span> },
  { id: "pct", head: "%", size: 100, align: "right", value: (h) => num(h.pnlpercentage), cell: (h) => <span className={gain(h.profitandloss)}>{num(h.pnlpercentage).toFixed(2)}%</span> },
];

/** One line of the funds statement. */
function Line({ label, tip, value, tone = "" }: { label: string; tip?: string; value: string; tone?: string }) {
  return (
    <div className="ledger-line" title={tip}>
      <dt>{label}</dt>
      <dd className={`num ${tone}`}>{value}</dd>
    </div>
  );
}

export default function AccountPage() {
  const { loggedIn, fail, session } = useApp();
  const funds = useFunds();
  const accounts = useAccounts().data ?? [];
  const who = accounts.find((a) => a.id === getAccount()) ?? accounts.find((a) => a.id === "main");
  const [tab, setTab] = useState<"trades" | "holdings">("trades");
  const [report, setReport] = useState(false);
  const shown = useShown();
  const trades = useQuery({ queryKey: ["trades"], queryFn: api.trades, subscribed: shown, enabled: loggedIn && tab === "trades", refetchInterval: 5000, retry: false });
  const hold = useQuery({ queryKey: ["holdings"], queryFn: api.holdings, subscribed: shown, enabled: loggedIn && tab === "holdings", refetchInterval: 15000, retry: false });
  useEffect(() => { for (const e of [funds.error, trades.error, hold.error]) if (e) fail(e); }, [funds.error, trades.error, hold.error]); // eslint-disable-line
  const f = funds.data;
  const t = hold.data?.totalholding;
  const money = (v?: number) => (v === undefined ? "-" : inr(v));
  const share = f && f.used + f.cash > 0 ? Math.min(100, (f.used / (f.used + f.cash)) * 100) : 0;

  return (
    <div className="page flex h-full flex-col gap-1.5 overflow-y-auto p-1.5">
      {report && <DayReport onClose={() => setReport(false)} />}
      <section className="panel shrink-0">
        <header className="pane-strip">
          <h2 className="pane-tab"><Wallet size={14} aria-hidden />Funds</h2>
          <span className="truncate text-[12px] text-muted">{who?.label ?? "Main account"}{session?.client ? ` · ${session.client}` : ""}</span>
          <div className="flex-1" />
          <button type="button" className="filter-btn" disabled={!loggedIn} title="Today on one page, with a note to yourself" onClick={() => setReport(true)}><NotebookPen size={13} aria-hidden />Day report</button>
        </header>
        <dl className="ledger">
          <Line label="Available cash" tip="Cash you can trade with now" value={money(f?.cash)} />
          <Line label="Margin used" tip="Blocked by positions and orders" value={money(f?.used)} />
          <Line label="Margin in use" value={f ? `${share.toFixed(1)}%` : "-"} />
          <Line label="Net balance" tip="Total funds with the broker" value={money(f?.net)} />
          <Line label="Day MTM" tip="Today's profit or loss" value={f ? sgn(f.m2m) : "-"} tone={f ? (f.m2m >= 0 ? "text-up" : "text-down") : ""} />
          {f && EXTRA.map(([k, l]) => <Line key={k} label={l} value={inr(num(f.raw[k]))} tone={num(f.raw[k]) === 0 ? "!text-faint" : ""} />)}
        </dl>
      </section>

      <section className="panel flex min-h-[320px] flex-1 flex-col overflow-hidden">
        <header className="pane-strip">
          <div className="pane-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "trades"} className="pane-tab" onClick={() => setTab("trades")}><ReceiptText size={14} aria-hidden />Trades today{trades.data && <span className="count quiet">{trades.data.length}</span>}</button>
            <button type="button" role="tab" aria-selected={tab === "holdings"} className="pane-tab" onClick={() => setTab("holdings")}><Coins size={14} aria-hidden />Holdings{hold.data && <span className="count quiet">{hold.data.holdings.length}</span>}</button>
          </div>
          <div className="flex-1" />
          {tab === "holdings" && t?.totalholdingvalue !== undefined && (
            <span className="num money-line truncate text-[12px] text-muted">Value <b className="text-bright">{inr(num(t.totalholdingvalue))}</b> · Invested <b className="text-bright">{inr(num(t.totalinvvalue))}</b> · P&amp;L <b className={num(t.totalprofitandloss) >= 0 ? "text-up" : "text-down"}>{sgn(num(t.totalprofitandloss))} ({num(t.totalpnlpercentage).toFixed(2)}%)</b></span>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!loggedIn ? <Empty>Log in to see this.</Empty> : tab === "trades" ? (
            !trades.data?.length ? <Empty>{trades.isLoading ? "Loading..." : "No trades today."}</Empty> : (
              <DataGrid id="trades" rows={[...trades.data].reverse()} cols={TRADE_COLS} density="compact" empty="No trades today."
                rowId={(x) => `${x.filltime}|${x.tradingsymbol}|${x.transactiontype}|${x.fillsize}|${x.fillprice}|${trades.data!.indexOf(x)}`}
                rowClass={(x) => (x.transactiontype === "BUY" ? "leg-buy" : "leg-sell")} />)
          ) : (
            !hold.data?.holdings.length ? <Empty>{hold.isLoading ? "Loading..." : "No holdings."}</Empty> :
              <DataGrid id="holdings" rows={hold.data.holdings} cols={HOLD_COLS} density="compact" empty="No holdings." rowId={(h) => h.tradingsymbol} />
          )}
        </div>
      </section>
    </div>
  );
}
