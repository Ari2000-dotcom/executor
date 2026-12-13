// The basket beside the ticket, and the review that shows every order before any of them is sent.
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import Send from "lucide-solid/icons/send";
import X from "lucide-solid/icons/x";
import { api, asError, getAccount, inr, type BasketSent, type MultiBasketRow } from "../api";
import { useAccounts } from "../hooks";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import { clearBasket, inSendOrder, removeLeg, sendBasket, sendToAccounts, useBasket, type Leg, type Step } from "../basket";
import { getLtp, useTickVersion } from "../ticks";
import { want } from "../watch";
import { optionOf } from "../premium";
import { shapeOf } from "../payoff";
import { contractOf } from "../contract";
import { Symbol } from "./NoteDetail";
import PremiumFigure from "./PremiumFigure";
import { blocked as guardAgainst } from "../guards";
import { Modal } from "./ui";

const priceOf = (l: Leg) => l.price || getLtp(l.exchange, l.token) || 0;
const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);

/** Net premium, and when every leg is an option of one underlying and expiry, what the whole can make and lose. */
function Summary(props: { legs: Leg[] }) {
  const ticks = useTickVersion();
  const sum = createMemo(() => {
    ticks();
    const options = props.legs.map((l) => ({ l, o: optionOf(l.symbol, l.strike), at: priceOf(l), c: contractOf(l.symbol) }));
    if (!options.length || options.some((x) => !x.o || !x.at)) return null;
    const net = options.reduce((s, x) => s + (x.l.side === "SELL" ? 1 : -1) * x.at * x.l.qty, 0);
    const together = options.every((x) => x.c && x.c.under === options[0].c!.under && x.c.expiry === options[0].c!.expiry);
    const s = together ? shapeOf(options.map((x) => ({ ...x.o!, units: (x.l.side === "BUY" ? 1 : -1) * x.l.qty, avg: x.at }))) : null;
    return { net, s };
  });
  return (
    <Show when={sum()}>
      <dl class="side-figures two" title="At the prices above or the latest price, held to expiry, before charges">
        <div><dt>Net premium</dt><dd><PremiumFigure value={sum()!.net} /></dd></div>
        <div><dt>Breakeven</dt><dd class="num !text-[13px]">{sum()!.s?.breakevens.length ? sum()!.s!.breakevens.map((b) => Math.round(b).toLocaleString("en-IN")).join(" and ") : "-"}</dd></div>
        <div><dt>Most you can make</dt><dd class="num money text-up !text-[13px]">{sum()!.s ? rs(sum()!.s!.maxProfit) : "-"}</dd></div>
        <div><dt>Most you can lose</dt><dd class="num money text-down !text-[13px]">{sum()!.s ? rs(sum()!.s!.maxLoss) : "-"}</dd></div>
      </dl>
    </Show>
  );
}

function LegLine(props: { l: Leg; step?: Step; onRemove?: () => void }) {
  const look = () => (props.step?.state === "sent" ? "text-up" : props.step?.state === "failed" || props.step?.state === "unsure" ? "text-down" : "text-muted");
  return (
    <li class="border-b border-line px-3 py-1.5 text-[12px] last:border-0">
      <div class="flex items-center gap-2">
        <span class={`side-key ${props.l.side === "BUY" ? "buy" : "sell"}`}>{props.l.side === "BUY" ? "Buy" : "Sell"}</span>
        <span class="num font-semibold text-bright">{props.l.qty}</span>
        <span class="min-w-0 flex-1 truncate"><Symbol code={props.l.symbol} /></span>
        <span class="num text-muted" title={props.l.price ? undefined : "Sent as a limit order just past the current price, so it fills like a market order"}>{props.l.price ? inr(props.l.price) : "Market"}{props.l.order.sl ? " · with stop loss" : ""}</span>
        {props.onRemove && <button type="button" class="text-muted hover:text-down" aria-label="Remove from basket" onClick={() => props.onRemove!()}><X size={13} /></button>}
      </div>
      {props.step && <div class={`mt-0.5 ${look()}`}>{props.step.state === "sending" ? "Sending..." : props.step.state === "sent" ? `Sent. ${props.step.text}` : props.step.state === "unsure" ? `Check the Orders page. ${props.step.text}` : props.step.text}</div>}
      {!props.step && props.l.unsure && <div class="mt-0.5 text-down">May already be with the broker. Check the Orders page, then remove it.</div>}
    </li>
  );
}

export default function Basket(props: { /** the review stays open in place, for the basket window */ inline?: boolean }) {
  const app = useApp();
  const legs = useBasket();
  // the legs as they were when the review opened, so sent ones stay listed with their answer
  const [review, setReview] = createSignal<Leg[] | null>(null);
  const [steps, setSteps] = createSignal<Record<string, Step>>({});
  const [busy, setBusy] = createSignal(false);
  let going = false;
  // the basket's prices are streamed, so sending does not have to ask for them
  createEffect(() => want("basket", legs().map((l) => ({ exchange: l.exchange, token: l.token }))));
  // which accounts it goes to: the one on screen unless others are ticked
  const accounts = useAccounts();
  const ready = () => (accounts.data ?? []).filter((a) => a.loggedIn);
  const [chosen, setChosen] = createSignal<string[]>([getAccount()]);
  const many = () => chosen().length > 1 || chosen()[0] !== getAccount();
  const nameOf = (id: string) => (accounts.data ?? []).find((a) => a.id === id)?.label ?? id;
  const [rows, setRows] = createSignal<MultiBasketRow<BasketSent>[]>([]);
  const toggle = (id: string, on: boolean) => setChosen((c) => (on ? [...c, id] : c.filter((x) => x !== id)));

  // the margin is worked out while the orders are being read, and again every few seconds, so Send goes at once
  const [margin, setMargin] = createSignal<{ ok: boolean; text: string } | null>(null);
  createEffect(() => {
    const list = review();
    if (!list) return;
    const to = chosen(), toMany = many();
    if (!to.length) { setMargin({ ok: false, text: "Tick at least one account." }); return; }
    let open = true, timer = 0;
    const ask = async () => {
      if (going || Object.keys(steps()).length || rows().length) return;
      const orders = inSendOrder(list).map((l) => l.order);
      try {
        if (toMany) {
          const r = await api.checkBasketAll(to, orders);
          const short = r.results.filter((x) => !x.ok);
          if (open) setMargin({ ok: !short.length, text: short.length
            ? `${short.length} of ${r.results.length} accounts will get nothing. ${short.slice(0, 5).map((x) => `${x.label}: ${x.error?.message}`).join(" ")}`
            : `All ${r.results.length} accounts have the margin.` });
        } else {
          const m = await api.checkBasket(orders);
          if (open) setMargin({ ok: true, text: m.available === null ? "No margin needed: these only close positions." : `Margin needed Rs ${inr(m.required)}, available Rs ${inr(m.available)}.` });
        }
      } catch (e) {
        const x = asError(e);
        if (open) setMargin({ ok: false, text: `${x.title}. ${x.message}` });
      }
      if (open) timer = window.setTimeout(ask, 7000);
    };
    setMargin(null);
    void ask();
    onCleanup(() => { open = false; clearTimeout(timer); });
  });

  const blocked = () => legs().some((l) => l.unsure);
  const send = async () => {
    const list = review();
    if (going || !list) return;
    going = true; setBusy(true);
    try {
      if (many()) {
        const results = await sendToAccounts(list, chosen());
        setRows(results);
        const whole = results.filter((x) => x.data?.sent === list.length).length;
        app.notify({ level: whole === results.length ? "ok" : "error", cat: "order", title: `Basket sent whole to ${whole} of ${results.length} accounts`,
          message: whole === results.length ? "The Orders page shows what the exchange did with them." : "Check the other accounts' Orders pages before sending anything again." }, true);
        return;
      }
      const sent = await sendBasket(list, (id, s) => setSteps((x) => ({ ...x, [id]: s })));
      app.notify({ level: sent === list.length ? "ok" : "error", cat: "order", title: sent === list.length ? `Basket sent: ${sent} orders` : `Basket stopped: ${sent} of ${list.length} orders sent`,
        message: sent === list.length ? "The Orders page shows what the exchange did with them." : "What was not sent is still in the basket. Check the Orders page." }, true);
    } catch (e) {
      app.fail(e);
    } finally {
      going = false; setBusy(false);
      app.refresh(); qc.invalidateQueries({ queryKey: ["book"] });
    }
  };
  const done = () => (Object.keys(steps()).length > 0 || rows().length > 0) && !busy();
  const close = () => { if (!going) { setReview(null); setSteps({}); setRows([]); } };
  const open = () => {
    const stop = legs().map((l) => guardAgainst(l.qty / l.lot)).find(Boolean);
    if (stop) return app.notify({ level: "error", cat: "risk", title: "Basket blocked by your own limit", message: stop }, true);
    setSteps({}); setRows([]); setChosen([getAccount()]); setReview(inSendOrder(legs()));
  };

  // in the basket window the review follows the basket, so the margin is known before Send is pressed
  createEffect(() => {
    if (!props.inline) return;
    const list = legs(), sending = busy(), finished = done();
    if (sending || finished) return;
    untrack(() => setReview(list.length ? inSendOrder(list) : null));
  });
  if (props.inline) {
    const key = (e: KeyboardEvent) => { if (e.key === "Enter" && e.ctrlKey && review() && !done()) { e.preventDefault(); void send(); } };
    window.addEventListener("keydown", key);
    onCleanup(() => window.removeEventListener("keydown", key));
  }

  const body = () => (
    <>
      <p class="mb-2 text-[13px] text-muted">The margin for all of them is checked first: if it is short, none is sent. A market leg is sent as a limit order just past the current price, so it fills at once. All buys go together, then all sells the moment every buy has filled. If a buy does not go through, no sell is sent. Orders already sent are not undone.</p>
      <Show when={ready().length > 1 && !done()}>
        <fieldset class="mb-2 flex max-h-24 flex-wrap items-center gap-x-4 gap-y-1 overflow-auto text-[12px]" disabled={busy()}>
          <legend class="label">Send to {chosen().length} of {ready().length} accounts</legend>
          <label class="flex items-center gap-1.5 font-semibold"><input type="checkbox" checked={chosen().length === ready().length} onChange={(e) => setChosen(e.currentTarget.checked ? ready().map((a) => a.id) : [getAccount()])} />All</label>
          <For each={ready()}>{(a) => <label class="flex items-center gap-1.5"><input type="checkbox" checked={chosen().includes(a.id)} onChange={(e) => toggle(a.id, e.currentTarget.checked)} />{a.label}</label>}</For>
        </fieldset>
      </Show>
      <Show when={rows().length}>
        <ul class="mb-2 max-h-48 overflow-auto border border-line">
          <For each={rows()}>{(x) => {
            const total = () => review()?.length ?? 0;
            const bad = () => x.data?.legs.find((s) => s.state !== "sent");
            return <li class={`border-b border-line px-3 py-1.5 text-[12px] last:border-0 ${x.data?.sent === total() ? "text-up" : "text-down"}`}>
              <b>{x.label || nameOf(x.account)}</b>: {x.data ? `${x.data.sent} of ${total()} sent${bad() ? `. ${bad()!.text}` : ` in ${x.data.ms} ms`}` : `${x.error?.title}. ${x.error?.message}`}
            </li>;
          }}</For>
        </ul>
      </Show>
      <ol class="max-h-[45vh] overflow-auto border border-line"><For each={review() ?? []}>{(l) => <LegLine l={l} step={steps()[l.id]} onRemove={props.inline && !busy() && !done() ? () => removeLeg(l.id) : undefined} />}</For></ol>
      <Show when={!done()}><p class={`mt-2 text-[12px] ${margin()?.ok === false ? "text-down" : "text-muted"}`}>{margin()?.text ?? "Checking margin..."}</p></Show>
      <div class="mt-3 flex justify-end gap-2">
        <Show when={done() || !props.inline}><button type="button" class="btn-ghost" disabled={busy()} onClick={close}>{done() ? (props.inline ? "Done" : "Close") : "Back"}</button></Show>
        <Show when={!done()}><button type="button" class="btn-primary" disabled={busy() || !chosen().length} onClick={send}><Send size={13} />{busy() ? "Sending..." : `Send ${review()?.length} order${(review()?.length ?? 0) > 1 ? "s" : ""}${chosen().length > 1 ? ` to ${chosen().length} accounts` : ""}`}</button></Show>
      </div>
    </>
  );

  if (props.inline)
    return (
      <Show when={review()} fallback={<p class="px-1 py-6 text-center text-[13px] text-muted">No orders yet. Pick an instrument above and press Enter to add it.</p>}>
        <Summary legs={review() ?? []} />
        <div class="pt-2">{body()}</div>
      </Show>
    );

  return (
    <Show when={legs().length || review()}>
      <section class="panel overflow-hidden !border-line-strong" aria-label="Basket">
        <header class="flex items-center gap-2 border-b border-line bg-raised px-3 py-1">
          <h2 class="text-[12px] font-semibold text-bright">Basket</h2>
          <span class="num text-[11px] text-muted">{legs().length}</span>
          <span class="flex-1" />
          <button type="button" class="side-toggle !h-[22px]" disabled={busy() || !legs().length} onClick={clearBasket}>Empty</button>
        </header>
        <ul><For each={inSendOrder(legs())}>{(l) => <LegLine l={l} onRemove={() => removeLeg(l.id)} />}</For></ul>
        <Summary legs={legs()} />
        <div class="border-t border-line p-2">
          <button type="button" class="btn-primary w-full justify-center" disabled={!app.loggedIn || !legs().length || blocked()} onClick={open}>
            <Send size={13} />Review {legs().length} order{legs().length > 1 ? "s" : ""}
          </button>
        </div>
        <Show when={review()}>
          <Modal title="Send basket" onClose={close} width={560}>
            {body()}
          </Modal>
        </Show>
      </section>
    </Show>
  );
}
