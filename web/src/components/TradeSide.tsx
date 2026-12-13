// Beside the order ticket: what you already hold and what is already waiting in this contract, so nothing is sent
// blind. Exit, stop loss, modify and cancel are the very same actions as in the tables.
import { createMemo, Show, type JSX } from "solid-js";
import Pencil from "lucide-solid/icons/pencil";
import X from "lucide-solid/icons/x";
import { PRODUCT, api, inr, num, orderId, posId, sgn, type Instr, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useLtp, useTickVersion } from "../ticks";
import { Keyed } from "../ext";
import { Symbol } from "./NoteDetail";
import { livePnl } from "./PositionsTable";
import { useOrderActions } from "./OrderActions";
import { breakeven, optionOf } from "../premium";

const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-muted");
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

function Holding(props: { p: Position; on: ReturnType<typeof useOrderActions>["positions"] }) {
  const tick = useLtp(() => props.p.exchange, () => props.p.token);
  const ticks = useTickVersion();
  const ltp = () => tick() ?? props.p.ltp;
  const pnl = () => { ticks(); tick(); return livePnl(props.p); };
  const covered = () => props.p.sl_qty >= Math.abs(props.p.net);
  const option = () => optionOf(props.p.symbol, props.p._strike);
  return (
    <div class="border-b border-line last:border-0">
      <dl class="side-figures">
        <div><dt>Net qty</dt><dd class={`num ${tone(props.p.net)}`}>{signed(props.p.net)}</dd></div>
        <div><dt>Avg. price</dt><dd class="num">{props.p.avg ? inr(props.p.avg) : "-"}</dd></div>
        <div><dt>LTP</dt><dd class="num">{ltp() ? inr(ltp()) : "-"}</dd></div>
        <div><dt>MTM</dt><dd class={`num money ${tone(pnl())}`}>{sgn(pnl())}</dd></div>
      </dl>
      <Show when={option() && props.p.avg > 0}>
        <div class="flex flex-wrap items-baseline gap-x-4 border-b border-line px-3 py-1.5 text-[12px] text-muted">
          <span>{props.p.net < 0 ? "Premium received" : "Premium paid"} <b class="num money text-bright">Rs {inr(props.p.avg * Math.abs(props.p.net))}</b></span>
          <span class="num">{inr(props.p.avg)} × {Math.abs(props.p.net)} qty</span>
          <span>Breakeven <b class="num text-bright">{inr(breakeven(option()!, props.p.avg))}</b></span>
        </div>
      </Show>
      <div class="flex items-center gap-2 px-3 py-1.5 text-[12px]">
        <span class="text-muted">{PRODUCT[props.p.product] ?? props.p.product}</span>
        <span class={covered() ? "text-muted" : "font-semibold text-warn-ink"}>
          {covered() ? "Stop loss in place" : props.p.sl_qty ? `Stop loss on ${props.p.sl_qty} of ${Math.abs(props.p.net)}` : "No stop loss"}
        </span>
        <span class="flex-1" />
        <button type="button" class="act act-sl" onClick={() => props.on.addSl(props.p)}>Stop loss</button>
        <button type="button" class="act act-all" onClick={() => props.on.exit(props.p)}>Exit</button>
      </div>
    </div>
  );
}

function Waiting(props: { o: Order; on: ReturnType<typeof useOrderActions>["orders"] }) {
  const at = () => (num(props.o.triggerprice) > 0 ? `trigger ${inr(num(props.o.triggerprice))}` : num(props.o.price) > 0 ? inr(num(props.o.price)) : "market");
  return (
    <li data-row={orderId(props.o)} class="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[12px] last:border-0">
      <span class={`side-key ${props.o.transactiontype === "BUY" ? "buy" : "sell"}`}>{props.o.transactiontype === "BUY" ? "Buy" : "Sell"}</span>
      <span class="num font-semibold text-bright">{props.o.quantity}</span>
      <span class="num min-w-0 flex-1 truncate text-muted">{at()} · {props.o._status}</span>
      <Show when={!props.o._app_only} fallback={<span class="text-muted">in Angel One</span>}>
        <button type="button" class="act" aria-label="Modify order" title="Modify" onClick={() => props.on.modify(props.o)}><Pencil size={12} /></button>
        <button type="button" class="act act-all" aria-label="Cancel order" title="Cancel" onClick={() => props.on.cancel(props.o)}><X size={12} /></button>
      </Show>
    </li>
  );
}

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <section class="panel overflow-hidden !border-line-strong" aria-label={props.title}>
      <header class="flex items-baseline gap-2 border-b border-line bg-raised px-3 py-1.5">
        <h2 class="text-[12px] font-semibold text-bright">{props.title}</h2>
        {props.note && <span class="min-w-0 truncate text-[11px] text-muted">{props.note}</span>}
      </header>
      {props.children}
    </section>
  );
}

export default function TradeSide(props: { sel: Instr | null; onPick: (i: Instr) => void }) {
  const app = useApp();
  const book = useBook();
  const positions = createMemo(() => book.data?.positions ?? []);
  const acts = useOrderActions(positions);

  const same = (exchange: string, token: string | null | undefined) => !!props.sel && exchange === props.sel.exchange && token === props.sel.token;
  const open = createMemo(() => positions().filter((p) => p.open));
  const held = createMemo(() => open().filter((p) => same(p.exchange, p.token)));
  const waiting = createMemo(() => (book.data?.orders ?? []).filter((o) => o._open && same(o.exchange, o._token ?? o.symboltoken)));
  const others = createMemo(() => open().filter((p) => !same(p.exchange, p.token)));
  // the ticket needs the whole instrument (lot, tick, freeze), which the search has
  const load = async (p: Position) => {
    try {
      const found = (await api.search(p.symbol)).find((i) => i.token === p.token && i.exchange === p.exchange);
      if (found) props.onPick(found); else app.fail({ code: "", title: "Could not load that contract", message: "Search for it above.", hint: "", broker: "" });
    } catch (e) { app.fail(e); }
  };
  const Other = (p: { p: Position }) => {
    const ticks = useTickVersion();
    const pnl = () => { ticks(); return livePnl(p.p); };
    return (
      <li class="border-b border-line last:border-0">
        <button type="button" class="flex w-full items-center gap-3 px-3 py-1 text-left text-[12px] hover:bg-hover" onClick={() => load(p.p)}>
          <span class="min-w-0 flex-1 truncate"><Symbol code={p.p.symbol} /></span>
          <span class={`num ${tone(p.p.net)}`}>{signed(p.p.net)}</span>
          <span class={`num money w-[84px] text-right ${tone(pnl())}`}>{sgn(pnl())}</span>
        </button>
      </li>
    );
  };

  return (
    <Show when={app.loggedIn && book.data}>
      <Show when={props.sel}>
        <Section title="Your position" note={app.session?.client ?? undefined}>
          <Show when={held().length} fallback={<p class="px-3 py-2 text-[12px] text-muted">Nothing open in this contract.</p>}>
            <Keyed each={held()} by={posId}>{(p) => <Holding p={p()} on={acts.positions} />}</Keyed>
          </Show>
        </Section>
      </Show>
      <Show when={waiting().length > 0}>
        <Section title="Waiting orders" note="in this contract">
          <ul><Keyed each={waiting()} by={orderId}>{(o) => <Waiting o={o()} on={acts.orders} />}</Keyed></ul>
        </Section>
      </Show>
      <Show when={others().length > 0}>
        <Section title={props.sel ? "Other open positions" : "Open positions"} note="click to load">
          <ul class="max-h-[220px] overflow-y-auto">
            <Keyed each={others()} by={posId}>{(p) => <Other p={p()} />}</Keyed>
          </ul>
        </Section>
      </Show>
      <acts.Dialogs />
    </Show>
  );
}
