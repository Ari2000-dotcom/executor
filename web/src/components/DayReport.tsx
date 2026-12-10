// The day on one page: how many orders went and what became of them, turnover, profit by underlying, why any were
// rejected, and a note to yourself for later.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api, getAccount, inr, num, sgn } from "../api";
import { useBook } from "../hooks";
import { useDay } from "../day";
import { dayOf } from "../notify";
import { saveCsv } from "../csv";
import { livePnl } from "./PositionsTable";
import { Modal } from "./ui";

const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "");
const NOTE = `ex-journal-${getAccount()}-`;

const Figures = ({ items }: { items: [string, React.ReactNode, string?][] }) => (
  <dl className="od-figures">{items.map(([n, v, look = ""]) => <div key={n}><dt>{n}</dt><dd className={`num ${look}`}>{v}</dd></div>)}</dl>
);

export default function DayReport({ onClose }: { onClose: () => void }) {
  const book = useBook().data;
  const trades = useQuery({ queryKey: ["trades"], queryFn: api.trades, retry: false }).data ?? [];
  const d = useDay();
  const today = dayOf(Date.now());
  const [note, setNote] = useState(() => localStorage.getItem(NOTE + today) ?? "");

  const orders = book?.orders ?? [], positions = book?.positions ?? [];
  const count = (re: RegExp) => orders.filter((o) => re.test(o._status)).length;
  const value = (side: string) => trades.filter((t) => t.transactiontype === side).reduce((s, t) => s + num(t.tradevalue), 0);
  const bought = value("BUY"), sold = value("SELL");
  const mtm = positions.reduce((s, p) => s + livePnl(p), 0);
  const byUnder = [...positions.reduce((m, p) => m.set(p._under, (m.get(p._under) ?? 0) + livePnl(p)), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const reasons = [...orders.filter((o) => /rejected/i.test(o._status) && o._note).reduce((m, o) => m.set(o._note, (m.get(o._note) ?? 0) + 1), new Map<string, number>())];
  const money = (v: number) => <span className="money">{inr(v)}</span>;

  return (
    <Modal title={`Day report · ${today}`} onClose={onClose} width={640}>
      <div className="od">
        <section className="od-block" aria-label="Profit and loss">
          <header><h3>Profit and loss</h3></header>
          <Figures items={[
            ["Day MTM", <span className="money">{sgn(mtm)}</span>, `od-big ${tone(mtm)}`],
            ["High", d.points.length ? <span className="money">{sgn(d.high)}</span> : "-", tone(d.high)],
            ["Low", d.points.length ? <span className="money">{sgn(d.low)}</span> : "-", tone(d.low)],
          ]} />
          {byUnder.length > 0 && <Figures items={byUnder.map(([u, v]) => [u, <span className="money">{sgn(v)}</span>, tone(v)])} />}
        </section>
        <section className="od-block" aria-label="Orders and trades">
          <header>
            <h3>Orders and trades</h3><span className="flex-1" />
            <button type="button" className="act act-conv" disabled={!trades.length} onClick={() => saveCsv("trades", ["Time", "Symbol", "Side", "Product", "Qty", "Price", "Value"],
              trades.map((t) => [t.filltime, t.tradingsymbol, t.transactiontype, t.producttype, t.fillsize, t.fillprice, t.tradevalue]))}><Download size={13} aria-hidden />Trades CSV</button>
          </header>
          <Figures items={[["Orders", orders.length], ["Completed", count(/complete/i)], ["Open", orders.filter((o) => o._open).length], ["Rejected", count(/rejected/i), count(/rejected/i) ? "text-down" : ""], ["Cancelled", count(/^cancel/i)]]} />
          <Figures items={[["Trades", trades.length], ["Bought for", money(bought)], ["Sold for", money(sold)], ["Turnover", money(bought + sold)]]} />
        </section>
        {reasons.length > 0 && (
          <section className="od-block" aria-label="Why orders were rejected">
            <header><h3>Why orders were rejected</h3></header>
            {reasons.map(([why, n]) => <div key={why} className="od-note flex gap-3"><b className="num">{n}×</b><span>{why}</span></div>)}
          </section>
        )}
        <section className="od-block" aria-label="Your note">
          <header><h3>Your note for today</h3><span className="text-muted">saved in this browser as you type</span></header>
          <textarea className="od-text" rows={4} value={note} placeholder="What worked, what did not, what to do tomorrow" onChange={(e) => { setNote(e.target.value); localStorage.setItem(NOTE + today, e.target.value); }} />
        </section>
        <p className="text-[11px] text-muted">For the account on screen. Before brokerage and taxes. High and low are from the time Executor was opened.</p>
      </div>
    </Modal>
  );
}
