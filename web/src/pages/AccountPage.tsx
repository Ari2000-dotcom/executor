import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, inr, num, PRODUCT, sgn } from "../api";
import { useApp } from "../store";
import { useFunds } from "../hooks";
import { Badge, Chip, Empty, PageHeader, Stat, Th } from "../components/ui";

const EXTRA: [string, string][] = [
  ["utilisedspan", "Span margin"], ["utilisedexposure", "Exposure margin"], ["utilisedoptionpremium", "Option premium"],
  ["collateral", "Collateral"], ["availableintradaypayin", "Intraday pay-in"], ["utilisedpayout", "Payout"],
];

export default function AccountPage() {
  const { loggedIn, fail } = useApp();
  const funds = useFunds();
  const [tab, setTab] = useState<"trades" | "holdings">("trades");
  const trades = useQuery({ queryKey: ["trades"], queryFn: api.trades, enabled: loggedIn && tab === "trades", refetchInterval: 5000, retry: false });
  const hold = useQuery({ queryKey: ["holdings"], queryFn: api.holdings, enabled: loggedIn && tab === "holdings", refetchInterval: 15000, retry: false });
  useEffect(() => { for (const e of [funds.error, trades.error, hold.error]) if (e) fail(e); }, [funds.error, trades.error, hold.error]); // eslint-disable-line
  const f = funds.data;
  const t = hold.data?.totalholding;

  return (
    <div className="page mx-auto max-w-[1400px] px-6 pb-10">
      <PageHeader title="Account" sub="Funds, today's trades and your long term holdings." />
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Available cash" value={f ? "Rs " + inr(f.cash) : "-"} featured />
        <Stat label="Margin used" value={f ? "Rs " + inr(f.used) : "-"} />
        <Stat label="Net balance" value={f ? "Rs " + inr(f.net) : "-"} />
        <Stat label="Day P&L (M2M)" value={f ? sgn(f.m2m) : "-"} tone={f ? (f.m2m >= 0 ? "up" : "down") : undefined} />
      </div>
      {f && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {EXTRA.map(([k, l]) => <div key={k} className="rounded-[8px] bg-panel px-3 py-2"><div className="text-[11px] text-muted">{l}</div><div className="num text-[13px]">{inr(num(f.raw[k]))}</div></div>)}
        </div>
      )}
      <div className="mb-3 flex gap-2"><Chip on={tab === "trades"} onClick={() => setTab("trades")}>Trades today</Chip><Chip on={tab === "holdings"} onClick={() => setTab("holdings")}>Holdings</Chip></div>
      <div className="overflow-hidden rounded-[10px] bg-panel">
        {!loggedIn ? <Empty>Log in to see this.</Empty> : tab === "trades" ? (
          !trades.data?.length ? <Empty>{trades.isLoading ? "Loading..." : "No trades today."}</Empty> : (
            <div className="max-h-[calc(100vh-520px)] min-h-[200px] overflow-auto"><table className="w-full text-[13px]">
              <thead><tr><Th>Time</Th><Th>Instrument</Th><Th>Side</Th><Th>Product</Th><Th n>Qty</Th><Th n>Price</Th><Th n>Value</Th></tr></thead>
              <tbody>{[...trades.data].reverse().map((x, i) => (
                <tr key={i} className="border-t border-line hover:bg-panel2">
                  <td className="num px-3 py-2 text-muted">{x.filltime}</td><td className="px-3 py-2 text-bright">{x.tradingsymbol}</td>
                  <td className="px-3 py-2"><Badge tone={x.transactiontype === "BUY" ? "up" : "down"}>{x.transactiontype}</Badge></td>
                  <td className="px-3 py-2 text-muted">{PRODUCT[x.producttype] ?? x.producttype}</td>
                  <td className="num px-3 py-2 text-right">{x.fillsize}</td><td className="num px-3 py-2 text-right text-muted">{inr(num(x.fillprice))}</td><td className="num px-3 py-2 text-right text-muted">{inr(num(x.tradevalue))}</td>
                </tr>))}</tbody></table></div>)
        ) : (
          !hold.data?.holdings.length ? <Empty>{hold.isLoading ? "Loading..." : "No holdings."}</Empty> : (
            <>
              {t?.totalholdingvalue !== undefined && (
                <div className="flex flex-wrap gap-6 border-b border-line px-4 py-3 text-[13px]">
                  <span className="text-muted">Value <span className="num text-text">{inr(num(t.totalholdingvalue))}</span></span>
                  <span className="text-muted">Invested <span className="num text-text">{inr(num(t.totalinvvalue))}</span></span>
                  <span className="text-muted">P&amp;L <span className={`num ${num(t.totalprofitandloss) >= 0 ? "text-up" : "text-down"}`}>{sgn(num(t.totalprofitandloss))} ({num(t.totalpnlpercentage).toFixed(2)}%)</span></span>
                </div>)}
              <div className="max-h-[calc(100vh-560px)] min-h-[160px] overflow-auto"><table className="w-full text-[13px]">
                <thead><tr><Th>Instrument</Th><Th n>Qty</Th><Th n>Avg price</Th><Th n>Last price</Th><Th n>P&amp;L</Th><Th n>%</Th></tr></thead>
                <tbody>{hold.data.holdings.map((h) => { const g = num(h.profitandloss) >= 0; return (
                  <tr key={h.tradingsymbol} className="border-t border-line hover:bg-panel2">
                    <td className="px-3 py-2 text-bright">{h.tradingsymbol}</td><td className="num px-3 py-2 text-right">{h.quantity}</td>
                    <td className="num px-3 py-2 text-right text-muted">{inr(num(h.averageprice))}</td><td className="num px-3 py-2 text-right text-muted">{inr(num(h.ltp))}</td>
                    <td className={`num px-3 py-2 text-right ${g ? "text-up" : "text-down"}`}>{sgn(num(h.profitandloss))}</td><td className={`num px-3 py-2 text-right ${g ? "text-up" : "text-down"}`}>{num(h.pnlpercentage).toFixed(2)}%</td>
                  </tr>); })}</tbody></table></div>
            </>)
        )}
      </div>
    </div>
  );
}
