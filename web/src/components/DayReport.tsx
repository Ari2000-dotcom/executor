// The day on one page: how many orders went and what became of them, turnover, profit by underlying, why any were
// rejected, and a note to yourself for later.
import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import Download from "lucide-solid/icons/download";
import { api, getAccount, inr, num, sgn } from "../api";
import { createQuery } from "../query";
import { useBook } from "../hooks";
import { useDay } from "../day";
import { dayOf } from "../notify";
import { saveCsv } from "../csv";
import { useTickVersion } from "../ticks";
import { livePnl } from "./PositionsTable";
import { Modal } from "./ui";

const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "");
const NOTE = `ex-journal-${getAccount()}-`;

const Figure = (props: { name: string; look?: string; children: JSX.Element }) => <div><dt>{props.name}</dt><dd class={`num ${props.look ?? ""}`}>{props.children}</dd></div>;
const Money = (props: { v: number }) => <span class="money">{inr(props.v)}</span>;

export default function DayReport(props: { onClose: () => void }) {
  const book = useBook();
  const tradesQ = createQuery(() => ({ queryKey: ["trades"], queryFn: api.trades, retry: false }));
  const trades = () => tradesQ.data ?? [];
  const d = useDay();
  const ticks = useTickVersion();
  const today = dayOf(Date.now());
  const [note, setNote] = createSignal(localStorage.getItem(NOTE + today) ?? "");

  const orders = () => book.data?.orders ?? [], positions = () => book.data?.positions ?? [];
  const count = (re: RegExp) => orders().filter((o) => re.test(o._status)).length;
  const value = (side: string) => trades().filter((t) => t.transactiontype === side).reduce((s, t) => s + num(t.tradevalue), 0);
  const bought = () => value("BUY"), sold = () => value("SELL");
  const mtm = createMemo(() => { ticks(); return positions().reduce((s, p) => s + livePnl(p), 0); });
  const byUnder = createMemo(() => { ticks(); return [...positions().reduce((m, p) => m.set(p._under, (m.get(p._under) ?? 0) + livePnl(p)), new Map<string, number>())].sort((a, b) => b[1] - a[1]); });
  const reasons = () => [...orders().filter((o) => /rejected/i.test(o._status) && o._note).reduce((m, o) => m.set(o._note, (m.get(o._note) ?? 0) + 1), new Map<string, number>())];

  return (
    <Modal title={`Day report · ${today}`} onClose={props.onClose} width={640}>
      <div class="od">
        <section class="od-block" aria-label="Profit and loss">
          <header><h3>Profit and loss</h3></header>
          <dl class="od-figures">
            <Figure name="Day MTM" look={`od-big ${tone(mtm())}`}><span class="money">{sgn(mtm())}</span></Figure>
            <Figure name="High" look={tone(d().high)}>{d().points.length ? <span class="money">{sgn(d().high)}</span> : "-"}</Figure>
            <Figure name="Low" look={tone(d().low)}>{d().points.length ? <span class="money">{sgn(d().low)}</span> : "-"}</Figure>
          </dl>
          <Show when={byUnder().length > 0}>
            <dl class="od-figures"><For each={byUnder()}>{([u, v]) => <Figure name={u} look={tone(v)}><span class="money">{sgn(v)}</span></Figure>}</For></dl>
          </Show>
        </section>
        <section class="od-block" aria-label="Orders and trades">
          <header>
            <h3>Orders and trades</h3><span class="flex-1" />
            <button type="button" class="act act-conv" disabled={!trades().length} onClick={() => saveCsv("trades", ["Time", "Symbol", "Side", "Product", "Qty", "Price", "Value"],
              trades().map((t) => [t.filltime, t.tradingsymbol, t.transactiontype, t.producttype, t.fillsize, t.fillprice, t.tradevalue]))}><Download size={13} />Trades CSV</button>
          </header>
          <dl class="od-figures">
            <Figure name="Orders">{orders().length}</Figure>
            <Figure name="Completed">{count(/complete/i)}</Figure>
            <Figure name="Open">{orders().filter((o) => o._open).length}</Figure>
            <Figure name="Rejected" look={count(/rejected/i) ? "text-down" : ""}>{count(/rejected/i)}</Figure>
            <Figure name="Cancelled">{count(/^cancel/i)}</Figure>
          </dl>
          <dl class="od-figures">
            <Figure name="Trades">{trades().length}</Figure>
            <Figure name="Bought for"><Money v={bought()} /></Figure>
            <Figure name="Sold for"><Money v={sold()} /></Figure>
            <Figure name="Turnover"><Money v={bought() + sold()} /></Figure>
          </dl>
        </section>
        <Show when={reasons().length > 0}>
          <section class="od-block" aria-label="Why orders were rejected">
            <header><h3>Why orders were rejected</h3></header>
            <For each={reasons()}>{([why, n]) => <div class="od-note flex gap-3"><b class="num">{n}×</b><span>{why}</span></div>}</For>
          </section>
        </Show>
        <section class="od-block" aria-label="Your note">
          <header><h3>Your note for today</h3><span class="text-muted">saved in this browser as you type</span></header>
          <textarea class="od-text" rows={4} value={note()} placeholder="What worked, what did not, what to do tomorrow" onInput={(e) => { setNote(e.currentTarget.value); localStorage.setItem(NOTE + today, e.currentTarget.value); }} />
        </section>
        <p class="text-[11px] text-muted">For the account on screen. Before brokerage and taxes. High and low are from the time Executor was opened.</p>
      </div>
    </Modal>
  );
}
