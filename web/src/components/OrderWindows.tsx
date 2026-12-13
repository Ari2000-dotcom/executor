// The pop-up windows, opened from anywhere with a key: F1 or + to buy, F2 or - to sell, F3 for a basket of orders.
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { api, asError, inr, num, productPairs, type ApiError, type Instr } from "../api";
import { addLeg, MOST_LEGS, useBasket } from "../basket";
import { createQuery } from "../query";
import { useApp } from "../store";
import { blocked } from "../guards";
import TradePage from "../pages/TradePage";
import { chainContext, fromChain } from "../chainContext";
import Basket from "./Basket";
import { Symbol } from "./NoteDetail";
import { ErrorBox, Modal } from "./ui";

export type Which = "buy" | "sell" | "basket";

const [open, setOpen] = createSignal<Which | null>(null);

/** One line to add an order to the basket: find it, say how much, press Enter. */
function Entry(props: { side: "BUY" | "SELL"; onSide: (s: "BUY" | "SELL") => void }) {
  const legs = useBasket();
  const [q, setQ] = createSignal("");
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [cursor, setCursor] = createSignal(0);
  const [lots, setLots] = createSignal("1");
  const [price, setPrice] = createSignal("");
  const [product, setProduct] = createSignal(0);
  const [error, setError] = createSignal<ApiError | string | null>(null);
  let search!: HTMLInputElement, lotsBox!: HTMLInputElement;
  let adding = false;
  const hits = createQuery(() => { const text = q().trim(); return { queryKey: ["search", text], queryFn: () => api.search(text), enabled: text.length >= 2 && !inst(), retry: false, staleTime: 60_000 }; });
  // opened over the option chain, its strikes are offered as soon as the box is in hand
  const [focused, setFocused] = createSignal(false);
  const local = createMemo(() => { const c = chainContext(); return c && focused() && !inst() ? fromChain(c, q()) : null; });
  const list = createMemo(() => local() ?? (inst() || q().trim().length < 2 ? [] : (hits.data ?? []).slice(0, 12)));
  const pairs = createMemo(() => productPairs(inst()?.exchange ?? "NFO"));

  const pick = (i: Instr) => { setInst(i); setQ(""); setError(null); queueMicrotask(() => { lotsBox.focus(); lotsBox.select(); }); };
  const add = async () => {
    const i = inst(), n = num(lots());
    if (adding) return;
    if (!i) return void setError("Pick an instrument first.");
    if (!(n >= 1 && Number.isInteger(n))) return void setError("Enter the number of lots as a whole number, 1 or more.");
    if (legs().length >= MOST_LEGS) return void setError(`A basket holds ${MOST_LEGS} orders.`);
    const stop = blocked(n);
    if (stop) return void setError(stop);
    const at = num(price());
    const order = {
      exchange: i.exchange, tradingsymbol: i.symbol, symboltoken: i.token, transactiontype: props.side, ordertype: at ? "LIMIT" : "MARKET",
      producttype: pairs()[Math.min(product(), 1)][1], duration: "DAY", quantity: n * i.lot, price: at ? price() : "", triggerprice: "", ordertag: "",
    };
    adding = true;
    try {
      await api.check(order);
      addLeg({ symbol: i.symbol, side: props.side, qty: n * i.lot, lot: i.lot, strike: i.strike, exchange: i.exchange, token: i.token, price: at, order });
      setInst(null); setPrice(""); setError(null);
      queueMicrotask(() => search.focus());
    } catch (e) { setError(asError(e)); } finally { adding = false; }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && e.ctrlKey) return; // Ctrl+Enter sends the basket
    if (list().length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list().length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
      if (e.key === "Enter") { e.preventDefault(); pick(list()[cursor()] ?? list()[0]); }
      // Esc clears what was typed; with nothing typed it closes the window
      if (e.key === "Escape" && q()) { e.stopPropagation(); setQ(""); }
    } else if (e.key === "Enter") { e.preventDefault(); void add(); }
  };

  return (
    <div onKeyDown={onKey}>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex overflow-hidden rounded-md border border-line-strong" role="group" aria-label="Side">
          <For each={["BUY", "SELL"] as const}>{(s) => (
            <button type="button" aria-pressed={props.side === s} title={s === "BUY" ? "F1" : "F2"} onClick={() => props.onSide(s)}
              class={`h-[30px] w-[52px] text-[12px] font-semibold ${props.side === s ? `text-on-fill ${s === "BUY" ? "bg-buy-fill" : "bg-sell-fill"}` : "text-muted"}`}>{s === "BUY" ? "Buy" : "Sell"}</button>
          )}</For>
        </div>
        <div class="relative min-w-[220px] flex-1">
          <input ref={(el) => { search = el; queueMicrotask(() => el.focus()); }} class="input !h-[30px] w-full" placeholder="Instrument, for example NIFTY 26000 CE" aria-label="Instrument" autocomplete="off" spellcheck={false}
            value={inst() ? inst()!.symbol : q()} onInput={(e) => { setInst(null); setQ(e.currentTarget.value); setCursor(0); }} onFocus={(e) => { e.currentTarget.select(); setFocused(true); }} onBlur={() => setFocused(false)} />
          <Show when={list().length}>
            <ul class="panel absolute left-0 right-0 top-full z-50 mt-1 max-h-[260px] overflow-y-auto !border-line-strong shadow-pop" role="listbox">
              <For each={list()}>{(i, n) => (
                <li role="option" aria-selected={n() === cursor()} class={`cursor-pointer border-b border-line px-3 py-1 text-[12px] ${n() === cursor() ? "bg-active" : ""}`}
                  onMouseEnter={() => setCursor(n())} onMouseDown={(e) => { e.preventDefault(); pick(i); }}>
                  <span class="num font-medium text-bright"><Symbol code={i.symbol} plain /></span>
                  <span class="ml-2 text-[11px] text-muted">{i.exchange}{i.expiry ? ` · lot ${i.lot}` : ""}</span>
                </li>
              )}</For>
            </ul>
          </Show>
        </div>
        <label class="flex items-center gap-1.5 text-[12px] text-muted">Lots
          <input ref={lotsBox} class="input num !h-[30px] !w-[64px] text-right" inputmode="numeric" aria-label="Lots" value={lots()} onInput={(e) => setLots(e.currentTarget.value)} />
        </label>
        <input class="input num !h-[30px] !w-[96px] text-right" inputmode="decimal" aria-label="Price, empty for market" placeholder="Market" value={price()} onInput={(e) => setPrice(e.currentTarget.value)} />
        <select class="field !h-[30px] !w-[120px]" aria-label="Product" value={product()} onChange={(e) => setProduct(+e.currentTarget.value)}>
          <For each={pairs()}>{(p, i) => <option value={i()} selected={i() === product()}>{p[0]}</option>}</For>
        </select>
        <button type="button" class="btn-ghost !h-[30px]" onClick={() => void add()}>Add</button>
      </div>
      <Show when={inst()}><p class="num mt-1 text-[11px] text-muted">{num(lots()) >= 1 ? `${num(lots()) * inst()!.lot} qty` : `1 lot = ${inst()!.lot}`}{num(price()) ? ` at ${inr(num(price()))}` : " at market"}</p></Show>
      <div class="mt-1"><ErrorBox error={error()} /></div>
    </div>
  );
}

export default function OrderWindows(props: { onLogin: () => void }) {
  const app = useApp();
  const [side, setSide] = createSignal<"BUY" | "SELL">("BUY");
  const close = () => setOpen(null);

  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    const typing = (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
    const which: Which | null = e.key === "F1" || (!typing && e.key === "+") ? "buy" : e.key === "F2" || (!typing && e.key === "-") ? "sell" : e.key === "F3" || (!typing && e.key === "*") ? "basket" : null;
    if (!which) return;
    e.preventDefault(); // F1 is the browser's help, F3 its find
    // inside the basket window F1 and F2 only choose the side of the next order
    if (open() === "basket" && which !== "basket") return void setSide(which === "buy" ? "BUY" : "SELL");
    // never on top of another box, such as a review waiting for its answer
    if (!open() && [...document.querySelectorAll('[role="dialog"]')].some((d) => !d.closest(".screen.off"))) return;
    setOpen(which);
  };
  window.addEventListener("keydown", key);
  onCleanup(() => window.removeEventListener("keydown", key));

  return (
    <>
      <Show when={open() === "buy" || open() === "sell"}>
        <Modal title={`${open() === "sell" ? "Sell" : "Buy"} order   (F1 buy · F2 sell · Enter review · Esc close)`} tone={open() === "sell" ? "sell" : "buy"} width={520} onClose={close}>
          <div class="-m-4 p-2"><TradePage onLogin={props.onLogin} window={{ side: open() === "sell" ? 1 : 0 }} /></div>
        </Modal>
      </Show>
      <Show when={open() === "basket"}>
        <Modal title="Basket order   (F1 buy · F2 sell · Enter add · Ctrl+Enter send · Esc close)" width={880} onClose={close}>
          <Show when={app.loggedIn} fallback={<div class="py-6 text-center"><button class="btn-primary" onClick={() => { close(); props.onLogin(); }}>Log in to trade</button></div>}>
            <Entry side={side()} onSide={setSide} />
            <div class="mt-2"><Basket inline /></div>
          </Show>
        </Modal>
      </Show>
    </>
  );
}
