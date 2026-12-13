import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import Search from "lucide-solid/icons/search";
import PanelRightOpen from "lucide-solid/icons/panel-right-open";
import X from "lucide-solid/icons/x";
import { api, asError, brokerName, brokerSuffix, getAccount, isKite, isKotak, inr, KIND, num, PRODUCT, productPairs, type ApiError, type Instr, type PlaceResult } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import { createQuery, queryClient as qc } from "../query";
import { Symbol } from "../components/NoteDetail";
import { contractOf } from "../contract";
import { want } from "../watch";
import PriceAlerts from "../components/PriceAlerts";
import TradeSide from "../components/TradeSide";
import PremiumCalc from "../components/PremiumCalc";
import DaysLeft from "../components/DaysLeft";
import RiskSizer from "../components/RiskSizer";
import Basket from "../components/Basket";
import Watchlist from "../components/Watchlist";
import { blocked } from "../guards";
import { MOST_LEGS, addLeg, useBasket } from "../basket";
import { optionOf } from "../premium";
import { useAccounts, useFunds } from "../hooks";
import { useLtp } from "../ticks";
import { chainContext, fromChain } from "../chainContext";
import { loadSl, saveSl, slPlan } from "../slmath";
import { ConfirmDialog } from "../components/Dialogs";
import { Badge, ErrorBox, NumBox, Seg } from "../components/ui";

type Draft = { side: 0 | 1; product: number; otype: number; lots: string; price: string; trig: string; validity: number; tag: string };
// Market, Limit and Stop loss limit. There is no stop loss market order anywhere in this app.
const OTYPES = ["MARKET", "LIMIT", "STOPLOSS_LIMIT"];
const OLABEL = ["Market", "Limit", "Stop loss limit"];
type OrderBody = Record<string, unknown>;

const stored = <T,>(key: string, none: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? none; } catch { return none; } };

export default function TradePage(props: {
  onLogin: () => void;
  /** the ticket alone, as a pop-up order window opened on this side */
  window?: { side: 0 | 1 };
}) {
  const app = useApp();
  const shown = useShown();
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [cursor, setCursor] = createSignal(0);
  const [sel, setSel] = createSignal<Instr | null>(stored<Instr | null>("ex-sel" + brokerSuffix, null));
  const [d, setD] = createSignal<Draft>({ side: 0, product: 0, otype: 0, lots: "1", price: "", trig: "", validity: 0, tag: "" });
  const [formErr, setFormErr] = createSignal<ApiError | string | null>(null);
  const [margin, setMargin] = createSignal("");
  const [pending, setPending] = createSignal<OrderBody | null>(null);
  const [dup, setDup] = createSignal<{ order: OrderBody; text: string } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [cool, setCool] = createSignal(false);
  let sending = false; // a second click before the first has finished does nothing
  // stop loss limit that goes out with the entry, placed the moment the entry fills
  const [slOn, setSlOn] = createSignal(false);
  const [slMode, setSlMode] = createSignal<"pct" | "price">("pct");
  const [slPct, setSlPct] = createSignal(loadSl().pct);
  const [slPrice, setSlPrice] = createSignal("");
  const [slGap, setSlGap] = createSignal(loadSl().gap);
  // Zerodha and Kotak Neo: an after market order, for when the market is shut
  const [amo, setAmo] = createSignal(false);
  // Angel One: a bracket order, a limit entry carrying its own target and stop loss in points
  const [bo, setBo] = createSignal(false);
  const [boTarget, setBoTarget] = createSignal("");
  const [boStop, setBoStop] = createSignal("");
  const angel = !isKite && !isKotak;
  const bracket = () => angel && bo();
  let box!: HTMLDivElement;
  // ---- several accounts: one order, sent to each chosen account through its own login and proxy
  const accountsQ = useAccounts();
  const accts = createMemo(() => accountsQ.data ?? []);
  const active = getAccount();
  const [picked, setPicked] = createSignal<string[]>(stored<string[]>("ex-picked" + brokerSuffix, []));
  const [lotsBy, setLotsBy] = createSignal<Record<string, string>>({});
  // the contracts picked lately, one click away
  const [recent, setRecent] = createSignal<Instr[]>((() => { const r = stored<Instr[]>("ex-recent" + brokerSuffix, []); return Array.isArray(r) ? r : []; })());
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setFormErr(null); setMargin(""); };

  // the search waits for a pause in the typing
  const [dq, setDq] = createSignal("");
  createEffect(() => { const v = q().trim(); const t = setTimeout(() => setDq(v), 160); onCleanup(() => clearTimeout(t)); });
  const hits = createQuery(() => { const text = dq(); return { queryKey: ["search", text], queryFn: () => api.search(text), enabled: text.length >= 2, retry: false, staleTime: 60_000 }; });
  createEffect(on(dq, () => setCursor(0)));
  const outside = (e: MouseEvent) => { if (!box.contains(e.target as Node)) setOpen(false); };
  document.addEventListener("mousedown", outside);
  onCleanup(() => document.removeEventListener("mousedown", outside));

  // live price from the market data feed; the plain request is only a fallback until the first tick arrives
  createEffect(() => { const s = sel(); untrack(() => want(props.window ? "window" : "ticket", s ? [{ exchange: s.exchange, token: s.token }] : [])); });
  onCleanup(() => { if (props.window) want("window", []); });
  const tick = useLtp(() => sel()?.exchange, () => sel()?.token);
  const ltpQ = createQuery(() => { const s = sel(); return { queryKey: ["ltp", s?.token], queryFn: () => api.ltp(s!), subscribed: shown(), enabled: app.loggedIn && !!s && !tick(), refetchInterval: 3000, retry: false }; });
  const ltp = createMemo(() => tick() ?? num(ltpQ.data?.ltp));

  const pick = (i: Instr) => {
    setSel(i); setQ(""); setOpen(false); setD((x) => ({ ...x, product: 0 })); setMargin(""); setFormErr(null);
    localStorage.setItem("ex-sel" + brokerSuffix, JSON.stringify(i));
    const next = [i, ...recent().filter((r) => r.token !== i.token || r.exchange !== i.exchange)].slice(0, 6);
    setRecent(next); localStorage.setItem("ex-recent" + brokerSuffix, JSON.stringify(next));
    // in the order window the next thing typed is the number of lots
    if (props.window) queueMicrotask(() => { const lotsBox = frame.querySelector<HTMLInputElement>('input[aria-label="Lots"]'); lotsBox?.focus(); lotsBox?.select(); });
  };

  /** done with this contract: an empty ticket again */
  const clear = () => {
    setSel(null); localStorage.removeItem("ex-sel" + brokerSuffix); setQ(""); setMargin(""); setFormErr(null); setSlOn(false); setSlPrice(""); setBo(false); setBoTarget(""); setBoStop("");
    setD((x) => ({ ...x, lots: "1", price: "", trig: "", tag: "" }));
  };
  // the panels beside the ticket can be put away
  const [side, setSide] = createSignal(localStorage.getItem("ex-trade-side") !== "off");
  const showSide = (on: boolean) => { setSide(on); localStorage.setItem("ex-trade-side", on ? "on" : "off"); };

  const lots = () => num(d().lots);
  const lotsOk = () => lots() >= 1 && Number.isInteger(lots());
  const units = createMemo(() => (sel() && lotsOk() ? lots() * sel()!.lot : 0));
  const pairs = createMemo(() => productPairs(sel()?.exchange ?? "NSE"));
  const needsPrice = () => d().otype >= 1;
  const needsTrig = () => d().otype === 2;
  const buy = () => d().side === 0;
  // looked up by id: with a thousand accounts, searching the list for each row would freeze the page
  const byId = createMemo(() => new Map(accts().map((a) => [a.id, a])));
  const known = createMemo(() => picked().filter((id) => byId().has(id)));
  const targets = createMemo(() => (known().length ? known() : [active]));
  const multi = () => targets().length > 1 || targets()[0] !== active;
  const lotsFor = (id: string) => lotsBy()[id] ?? d().lots;
  const unitsFor = (id: string) => (sel() && num(lotsFor(id)) >= 1 && Number.isInteger(num(lotsFor(id))) ? num(lotsFor(id)) * sel()!.lot : 0);
  const notReady = () => (multi() ? targets().filter((id) => !byId().get(id)?.loggedIn) : []);
  const nameOf = (id: string) => byId().get(id)?.label ?? id;
  const names = (ids: string[]) => `${ids.slice(0, 10).map(nameOf).join(", ")}${ids.length > 10 ? ` and ${ids.length - 10} more` : ""}`;
  const chosen = createMemo(() => new Set(targets()));
  const [find, setFind] = createSignal("");
  const found = createMemo(() => { const w = find().trim().toLowerCase(); return w ? accts().filter((a) => `${a.label} ${a.client}`.toLowerCase().includes(w)) : accts(); });
  /** the rows drawn: a list this long is searched, not scrolled */
  const listed = createMemo(() => found().slice(0, 100).map((a) => a.id));
  const keep = (ids: string[]) => { const next = ids.length ? ids : [active]; setPicked(next); localStorage.setItem("ex-picked" + brokerSuffix, JSON.stringify(next)); };
  const togglePick = (id: string) => {
    const base = known().length ? known() : [active];
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    const keepAtLeast = next.length ? next : [active];
    setPicked(keepAtLeast); localStorage.setItem("ex-picked" + brokerSuffix, JSON.stringify(keepAtLeast));
  };
  const order = createMemo(() => {
    const s = sel(), x = d();
    return !s ? null : {
      exchange: s.exchange, tradingsymbol: s.symbol, symboltoken: s.token,
      transactiontype: x.side === 0 ? "BUY" : "SELL", ordertype: OTYPES[x.otype], producttype: pairs()[Math.min(x.product, 1)][1],
      duration: x.validity === 0 ? "DAY" : "IOC", quantity: units(), price: x.price, triggerprice: x.trig, ordertag: x.tag,
      ...(bracket() ? { producttype: "BO", ordertype: "LIMIT", duration: "DAY", squareoff: boTarget(), stoploss: boStop() } : {}),
      ...((isKite || isKotak) && amo() ? { amo: true } : {}),
    };
  });

  const refPrice = createMemo(() => (needsPrice() && num(d().price) ? num(d().price) : ltp()));
  const value = () => (units() && refPrice() ? units() * refPrice() : 0);

  // ---- split into the exchange's per-order limit
  const max = () => sel()?.max_qty ?? 0;
  const pieces = createMemo(() => {
    const u = units(), m = max();
    return (u && m && u > m ? [...Array(Math.floor(u / m)).fill(m), ...(u % m ? [u % m] : [])] : u ? [u] : []) as number[];
  });

  // ---- stop loss limit: trigger from % or price, limit = trigger +/- the gap you set
  const plan = createMemo(() => slPlan({ entryIsBuy: buy(), ref: refPrice(), mode: slMode(), pct: slPct(), price: slPrice(), gap: slGap(), tick: sel()?.tick ?? 0.05 }));
  // what the stop loss would cost if it fills at its limit price, over every account the order goes to
  const sendUnits = () => (multi() ? targets().reduce((s, id) => s + unitsFor(id), 0) : units());
  const perUnitRisk = () => (buy() ? refPrice() - plan().limit : plan().limit - refPrice());
  const atRisk = () => (slOn() && !plan().error && refPrice() && sendUnits() ? Math.max(0, perUnitRisk()) * sendUnits() : 0);
  // buying an option costs its whole premium, so it can be checked against free cash before the broker refuses it
  const funds = useFunds();
  const cash = () => funds.data?.cash;
  const short = () => !multi() && buy() && !!sel() && /(CE|PE)$/.test(sel()!.symbol) && cash() !== undefined && value() > cash()!;
  const option = createMemo(() => (sel() ? optionOf(sel()!.symbol, sel()!.strike) : null));
  const basket = useBasket();
  const inputError = (title: string, message: string, code = "INPUT") => { setFormErr({ code, title, message, hint: "", broker: "" }); };
  const slSpec = () => (slOn() && !plan().error ? { trigger: plan().trigger.toFixed(2), price: plan().limit.toFixed(2) } : null);
  /** the order on the ticket goes into the basket instead of out to the exchange */
  const toBasket = async () => {
    const o = order(), s = sel();
    if (!o || !s || !units()) return;
    const stop = blocked(lots());
    if (stop) return inputError("Blocked by your own limit", stop, "GUARD");
    if (slOn() && plan().error) return inputError("Check the stop loss", plan().error!);
    const sl = slSpec();
    const leg = { symbol: s.symbol, side: buy() ? "BUY" as const : "SELL" as const, qty: units(), lot: s.lot, strike: s.strike, exchange: s.exchange, token: s.token, price: needsPrice() ? num(d().price) : 0, order: sl ? { ...o, sl } : o };
    try {
      await api.check(o);
      addLeg(leg);
      showSide(true);
    } catch (e) { setFormErr(asError(e)); }
  };

  // the button says exactly what will happen
  const priceText = () => (d().otype === 0 ? "at market" : d().otype === 1 ? `at ${num(d().price) ? inr(num(d().price)) : "your price"}` : `at ${num(d().price) ? inr(num(d().price)) : "your price"}, trigger ${num(d().trig) ? inr(num(d().trig)) : "?"}`);
  const contract = () => {
    const s = sel();
    if (!s) return "";
    const opt = /(CE|PE)$/.exec(s.symbol);
    return opt && s.strike > 0 ? `${s.name} ${s.strike} ${opt[1]}` : s.symbol;
  };
  const action = () => `${buy() ? "Buy" : "Sell"} ${units() || ""} ${contract()} ${priceText()}`.replace(/\s+/g, " ");

  const checkOnly = async () => {
    try { await api.check(order()); return true; } catch (e) { setFormErr(asError(e)); return false; }
  };
  /** Every order is reviewed before it goes out. */
  const submit = async () => {
    const o = order();
    if (!o || sending) return;
    if (!lotsOk()) return inputError("Check what you entered", "Enter the number of lots as a whole number, 1 or more.");
    if (slOn() && plan().error) return inputError("Check the stop loss", plan().error!);
    // The review box opens at once. The server's check runs while you read it; if it finds a mistake the box closes with the reason.
    if (multi()) {
      if (notReady().length) return inputError("Some accounts are not logged in", `Log in ${names(notReady())} first (Accounts page), or untick ${notReady().length > 1 ? "them" : "it"}.`);
      const bad = targets().filter((id) => !unitsFor(id));
      if (bad.length) return inputError("Check the lots", `Enter whole lots, 1 or more, for ${names(bad)}.`);
    }
    const stop = blocked(multi() ? Math.max(...targets().map((id) => num(lotsFor(id)))) : lots());
    if (stop) return inputError("Blocked by your own limit", stop, "GUARD");
    const sl = slSpec();
    const full = { ...(sl ? { ...o, sl } : o), ...(multi() ? { _accounts: targets() } : {}) };
    setPending(full);
    api.check(o).catch((e) => { setPending(null); setFormErr(asError(e)); });
  };
  const send = async (o: OrderBody) => {
    if (sending) return;
    sending = true; setBusy(true);
    try {
      if (slOn()) saveSl({ pct: slPct(), gap: slGap() });
      if (Array.isArray(o._accounts)) {
        const { _accounts, sl, ...rest } = o as OrderBody & { _accounts: string[] };
        const qty = Object.fromEntries(_accounts.map((id) => [id, unitsFor(id)]));
        const m = await api.multiPlace({ accounts: _accounts, order: rest, sl, qty });
        const bad = m.results.filter((x) => !x.ok || x.data?.error);
        const lines = m.results.filter((x) => x.ok && !x.data?.error).map((x) => `${x.label}: order ${x.data?.orders.map((y) => y.orderid).join(", ")}`);
        if (m.sent) app.good(`Sent to ${m.sent} of ${m.results.length} accounts`, `${rest.transactiontype} ${rest.tradingsymbol}\nSent out in ${m.our_ms} ms, all replies in ${m.all_ms} ms\n${lines.slice(0, 10).join("\n")}${lines.length > 10 ? `\nand ${lines.length - 10} more` : ""}`);
        for (const x of bad.slice(0, 5)) {
          const e = x.error ?? x.data?.error;
          if (e) app.fail({ ...e, title: `${nameOf(x.account)}: ${e.title}`, hint: e.hint });
        }
        if (bad.length > 5) app.fail({ title: `${bad.length - 5} more accounts failed`, message: "Check the Accounts and Orders pages for them." } as any);
        app.refresh(); qc.invalidateQueries({ queryKey: ["book"] });
        return;
      }
      const r: PlaceResult = await api.place(o);
      const ids = r.orders.map((x) => x.orderid).join(", ");
      const what = `${o.transactiontype === "BUY" ? "Buy" : "Sell"} ${o.quantity} ${o.tradingsymbol}`;
      if (r.error) {
        app.fail({ ...r.error, title: `Only ${r.orders.length} order${r.orders.length > 1 ? "s" : ""} confirmed. ${r.unsent} units ${r.unsure ? "may or may not have gone" : "were NOT sent"}`, message: `${r.error.title}. ${r.error.message}`, hint: `Sent: ${ids}. Check the Orders page, then send the rest again.` });
      } else {
        const lines = [
          what,
          `Order number${r.orders.length > 1 ? "s" : ""} ${ids}.`,
          `${brokerName} answered in ${r.total_ms} ms${r.sliced ? ` for all ${r.orders.length} pieces (${r.orders.map((x) => x.qty).join(" + ")})` : ""}.`,
          ...(r.sl_armed ? ["The stop loss limit goes in the moment the entry fills."] : []),
        ];
        app.good(r.sliced ? `Sent as ${r.orders.length} orders` : "Order sent", lines.join("\n"));
      }
      app.refresh(); qc.invalidateQueries({ queryKey: ["book"] });
    } catch (e) {
      const x = asError(e);
      if (x.code === "DUPLICATE") setDup({ order: o, text: x.message }); else app.fail(e);
    } finally {
      setBusy(false); setCool(true);
      setTimeout(() => { sending = false; setCool(false); }, 1500);
    }
  };
  const checkMargin = async () => {
    const o = order();
    if (!o) return;
    if (!(await checkOnly())) return;
    setMargin("Checking...");
    try { setMargin("Rs " + inr((await api.margin(o)).required)); } catch (e) { setMargin(""); app.fail(e); }
  };

  // a window opened over the option chain offers that chain's strikes, without asking the server
  const chainOf = () => (props.window ? chainContext() : null);
  const local = createMemo(() => { const c = chainOf(); return c ? fromChain(c, q()) : null; });
  const list = createMemo(() => local() ?? hits.data ?? []);
  const onKey = (e: KeyboardEvent) => {
    if (!list().length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list().length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); pick(list()[cursor()]); }
    // Esc closes the list first, and only then the window around it
    if (e.key === "Escape" && open()) { e.stopPropagation(); setOpen(false); }
  };

  /** the words of the review box, fixed at the moment it opens */
  const Review = (p: { o: OrderBody }) => {
    const o = p.o, accounts = o._accounts as string[] | undefined, sl = o.sl as { trigger: string; price: string } | undefined;
    const bought = o.transactiontype === "BUY", parts = pieces();
    return (
      <ConfirmDialog tone={bought ? "buy" : "sell"} title={`${bought ? "Buy" : "Sell"} ${o.tradingsymbol}`} action={accounts ? `Send to ${accounts.length} accounts` : `Send ${parts.length > 1 ? parts.length + " orders " : ""}to exchange`}
        onClose={() => setPending(null)} onYes={() => send(o)}
        body={<>
          <div class={`mb-3 text-[15px] ${bought ? "text-buy" : "text-sell"}`}>{bought ? "Buy" : "Sell"} {String(o.quantity)} units</div>
          {KIND[String(o.ordertype)]}{num(o.price) > 0 ? ` at ${inr(num(o.price))}` : ""}{num(o.triggerprice) > 0 ? `, trigger ${inr(num(o.triggerprice))}` : ""}
          {"\n"}{PRODUCT[String(o.producttype)]}, {o.duration === "DAY" ? "valid for the day" : "immediate or cancel"}
          {accounts ? `\n\nTo ${accounts.length} accounts:\n` + accounts.slice(0, 10).map((id) => `${nameOf(id)}: ${unitsFor(id)} units (${lotsFor(id)} lots)`).join("\n") + (accounts.length > 10 ? `\nand ${accounts.length - 10} more, ${accounts.reduce((n, id) => n + unitsFor(id), 0)} units in all` : "") : ""}
          {parts.length > 1 && !accounts ? `\nSent as ${parts.length} orders: ${parts.join(" + ")} (exchange limit ${max()} per order)` : ""}
          {sl ? `\nThen the moment it fills: stop loss limit, trigger ${inr(num(sl.trigger))}, limit ${inr(num(sl.price))}, for the filled quantity` : ""}
          {o.producttype === "BO" ? `\nBracket order: target ${String(o.squareoff)} points, stop loss ${String(o.stoploss)} points from your price` : ""}
          {o.amo ? "\nAfter market order: it goes to the exchange when the market opens" : ""}
          {"\n\n"}<span class="text-muted">{o.amo ? "This is queued with the broker." : "This goes straight to the exchange."}</span>
        </>} />
    );
  };

  // as a window: F1 and F2 turn it to buy or sell, Enter reviews the order, and typing can start at once
  let frame!: HTMLDivElement;
  createEffect(() => { const w = props.window; if (w) untrack(() => set({ side: w.side })); });
  if (props.window) {
    // over the chain the strike is chosen afresh: with a contract left from before, a typed strike would land in Lots
    if (untrack(chainOf)) { setSel(null); setD((x) => ({ ...x, lots: "1", price: "", trig: "" })); }
    queueMicrotask(() => {
      const first = frame.querySelector<HTMLInputElement>(sel() ? 'input[aria-label="Lots"]' : 'input[aria-label="Search instrument"]');
      first?.focus(); first?.select();
    });
  }
  const windowKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (!props.window || e.key !== "Enter" || e.defaultPrevented || t.tagName !== "INPUT" || (t as HTMLInputElement).type === "checkbox" || pending() || dup()) return;
    e.preventDefault();
    void submit();
  };

  return (
    <div ref={frame} onKeyDown={windowKey} class={props.window ? "" : `page trade-grid ${side() ? "" : "alone"}`}>
      <div class="min-w-0">
      {/* ---------- search */}
      <div class="relative mb-2" ref={box}>
        <label class="flex h-[32px] items-center gap-2 rounded-md border border-line-strong bg-field px-2.5 focus-within:border-focus">
          <Search size={14} class="text-muted" />
          <input class="min-w-0 flex-1 bg-transparent text-[13px] text-bright outline-none placeholder:text-muted" value={q()} placeholder="Search instrument, for example NIFTY 26000 CE" aria-label="Search instrument" autocomplete="off" spellcheck={false}
            onInput={(e) => { setQ(e.currentTarget.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
        </label>
        <Show when={open() && (local() !== null || dq().length >= 2)}>
          <div class="panel absolute left-0 right-0 top-full z-20 mt-1 max-h-[300px] overflow-y-auto !border-line-strong shadow-pop">
            {local() === null && hits.isError ? <div class="px-3 py-3 text-muted">{asError(hits.error).message}</div> :
              local() === null && hits.isLoading ? <div class="px-3 py-3 text-muted">Searching...</div> :
              !list().length ? <div class="px-3 py-3 text-muted">Nothing matches. Try fewer words.</div> :
              <For each={list()}>
                {(i, n) => (
                  <button onMouseEnter={() => setCursor(n())} onClick={() => pick(i)}
                    class={`flex w-full items-center gap-3 border-b border-line px-3 py-1.5 text-left ${n() === cursor() ? "bg-active" : ""}`}>
                    <span class="min-w-0 flex-1">
                      <span class="num block truncate font-medium text-bright"><Symbol code={i.symbol} plain /></span>
                      <span class="block truncate text-[11px] text-muted">{i.name}{i.expiry ? `  expiry ${i.expiry}  lot ${i.lot}` : ""}</span>
                    </span>
                    <Badge tone="muted">{i.exchange}</Badge>
                  </button>
                )}
              </For>}
          </div>
        </Show>
        <Show when={!props.window && recent().length > 0}>
          <div class="recents" aria-label="Recent instruments">
            <For each={recent()}>
              {(r) => (
                <button type="button" aria-pressed={sel()?.token === r.token && sel()?.exchange === r.exchange} onClick={() => pick(r)}>
                  <Symbol code={r.symbol} plain />
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={app.session?.scripNote}><div class="mt-1 text-[11px] text-muted">{app.session!.scripNote}</div></Show>
      </div>

      {/* ---------- order window */}
      <section class="panel overflow-hidden !border-line-strong shadow-pop">
        <header class={`flex min-h-[48px] items-center gap-3 px-3 py-2 text-on-fill ${buy() ? "bg-buy-fill" : "bg-sell-fill"}`}>
          <div class="min-w-0 flex-1">
            <div class="truncate text-[14px] font-semibold leading-tight">{sel() ? contract() : "No instrument chosen"}</div>
            <div class="mt-0.5 truncate text-[11px] leading-tight opacity-80">{sel() ? `${sel()!.exchange}${sel()!.expiry ? ` · ${sel()!.expiry}` : ""} · lot ${sel()!.lot}` : "Search above to start"}<Show when={sel()}><DaysLeft expiry={sel()!.expiry} /></Show></div>
          </div>
          <Show when={sel()}><div class="num text-[16px] font-semibold">{ltp() ? inr(ltp()) : app.loggedIn ? "..." : "-"}</div></Show>
          <div class="flex overflow-hidden rounded-md bg-black/25 p-0.5" role="group" aria-label="Side">
            <For each={["Buy", "Sell"]}>
              {(x, i) => (
                <button type="button" onClick={() => set({ side: i() as 0 | 1 })} aria-pressed={d().side === i()}
                  class={`h-[22px] w-[40px] rounded-sm text-[12px] font-semibold ${d().side === i() ? "bg-on-fill text-black" : "text-on-fill opacity-75 hover:opacity-100"}`}>{x}</button>
              )}
            </For>
          </div>
          <Show when={sel()}><button type="button" class="ticket-close" aria-label="Close this contract" title="Close this contract" onClick={clear}><X size={15} /></button></Show>
        </header>

        <div class="space-y-3 p-3">
          <div class="grid grid-cols-2 gap-2">
            <div><span class="label">Product</span>
              <Seg value={d().product} onChange={(v) => set({ product: v })} items={pairs().map((p, i) => ({ id: i, label: p[0] }))} /></div>
            <div><span class="label">Validity</span>
              <Seg value={d().validity} onChange={(v) => set({ validity: v })} items={[{ id: 0, label: "Day", hint: "Stays open until the market closes" }, { id: 1, label: "IOC", hint: "Fills what it can right now and cancels the rest" }]} /></div>
          </div>

          <div class="grid grid-cols-3 items-start gap-2">
            <div><span class="label">Lots</span>
              <NumBox label="Lots" value={d().lots} onChange={(v) => set({ lots: v })} step={1} min={1} />
              <div class="quick-lots" role="group" aria-label="Quick lots">
                <For each={[1, 2, 5, 10]}>{(n) => <button type="button" aria-pressed={d().lots === String(n)} title={sel() ? `${n} lot${n > 1 ? "s" : ""} = ${n * sel()!.lot} qty` : undefined} onClick={() => set({ lots: String(n) })}>{n}</button>}</For>
              </div>
              <Show when={sel()}><span class="num mt-1 block text-[11px] text-muted">{lotsOk() ? `= ${units()} qty` : `1 lot = ${sel()!.lot}`}</span></Show></div>
            <div class={needsPrice() ? "" : "opacity-45"}><span class="label">{d().otype === 2 ? "Limit price" : "Price"}</span>
              <Show when={needsPrice()} fallback={<div class="flex h-[30px] items-center justify-end rounded-md border border-line-strong px-2 text-[12px] text-muted">Market</div>}>
                <NumBox label="Price" value={d().price} onChange={(v) => set({ price: v })} step={sel()?.tick || 0.05} seed={ltp()} />
              </Show></div>
            <div class={needsTrig() ? "" : "opacity-45"}><span class="label">Trigger</span>
              <Show when={needsTrig()} fallback={<div class="flex h-[30px] items-center justify-end rounded-md border border-line-strong px-2 text-[12px] text-muted">-</div>}>
                <NumBox label="Trigger price" value={d().trig} onChange={(v) => set({ trig: v })} step={sel()?.tick || 0.05} seed={ltp()} />
              </Show></div>
          </div>

          <div><span class="label">Order type</span>
            <Seg value={d().otype} onChange={(v) => set({ otype: v })} items={OLABEL.map((l, i) => ({ id: i, label: l }))} /></div>

          <div class="flex items-center justify-between gap-3">
            <label class="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-bright" title="Placed the moment your entry fills, for exactly the quantity that filled">
              <input type="checkbox" checked={slOn()} disabled={bracket()} onChange={(e) => { setSlOn(e.currentTarget.checked); setFormErr(null); }} />
              Stop loss
            </label>
            <input class="h-[26px] w-[160px] rounded-md border border-line-strong bg-field px-2 text-[12px] text-bright outline-none placeholder:text-muted focus:border-focus" value={d().tag} maxlength={19} aria-label="Tag" placeholder="Tag (optional)" onInput={(e) => set({ tag: e.currentTarget.value })} />
          </div>

          <Show when={angel}>
            <label class="flex cursor-pointer items-center gap-2 text-[13px]" title="Angel One's bracket order. The entry is a limit order; the target and stop loss go with it">
              <input type="checkbox" checked={bo()} onChange={(e) => { const on = e.currentTarget.checked; setBo(on); setFormErr(null); if (on) { setSlOn(false); set({ otype: 1, validity: 0 }); } }} />
              Bracket order (target and stop loss with the entry)
            </label>
            <Show when={bo()}>
              <div class="grid grid-cols-2 gap-2 rounded-md border border-line bg-raised p-2">
                <div><span class="label">Target (points)</span><NumBox label="Bracket target in points" value={boTarget()} onChange={setBoTarget} step={1} placeholder="e.g. 20" /></div>
                <div><span class="label">Stop loss (points)</span><NumBox label="Bracket stop loss in points" value={boStop()} onChange={setBoStop} step={1} placeholder="e.g. 10" /></div>
                <p class="col-span-2 text-[11px] text-muted">Points from your price. Angel One may refuse bracket orders for an account, and closes them itself at 3:10 pm.</p>
              </div>
            </Show>
          </Show>

          <Show when={isKite || isKotak}>
            <label class="flex cursor-pointer items-center gap-2 text-[13px]" title="For when the market is shut: The broker holds the order and sends it when the market opens">
              <input type="checkbox" checked={amo()} onChange={(e) => { setAmo(e.currentTarget.checked); setFormErr(null); }} />
              After market order (AMO)
            </label>
          </Show>

          <Show when={slOn()}>
            <div class="space-y-2 rounded-md border border-line bg-raised p-2">
              <div class="grid grid-cols-3 gap-2">
                <div><span class="label">Set by</span>
                  <Seg value={slMode() === "pct" ? 0 : 1} onChange={(v) => setSlMode(v === 0 ? "pct" : "price")} items={[{ id: 0, label: "%" }, { id: 1, label: "Price" }]} /></div>
                <Show when={slMode() === "pct"} fallback={<div><span class="label">Trigger</span><NumBox label="Stop loss trigger price" value={slPrice()} onChange={setSlPrice} step={sel()?.tick || 0.05} seed={ltp()} /></div>}>
                  <div><span class="label">Distance</span><NumBox label="Distance percent" value={slPct()} onChange={setSlPct} step={1} unit="%" /></div>
                </Show>
                <div title="Rupees between the trigger and the limit. A bigger gap fills more easily in a fast move"><span class="label">Gap (Rs)</span>
                  <NumBox label="Gap in rupees" value={slGap()} onChange={setSlGap} step={0.5} placeholder="e.g. 5" /></div>
              </div>
              {plan().error && (slGap() || slPrice())
                ? <p class="text-[12px] text-down">{plan().error}</p>
                : <p class="num text-[12px] text-muted">{buy() ? "Sells" : "Buys back"} at trigger <b class="text-bright">{plan().trigger ? inr(plan().trigger) : "-"}</b>, limit <b class="text-bright">{plan().limit ? inr(plan().limit) : "-"}</b></p>}
            </div>
          </Show>

          <Show when={accts().length > 1}>
            <div>
              <span class="label">Send to</span>
              <Show when={accts().length > 8}>
                <div class="mb-1 flex items-center gap-2 text-[12px]">
                  <input class="input !h-[24px] min-w-0 flex-1" placeholder="Search accounts" aria-label="Search accounts to send to" value={find()} onInput={(e) => setFind(e.currentTarget.value)} />
                  <span class="num text-muted">{targets().length} of {accts().length}</span>
                  <button type="button" class="link" onClick={() => keep([...new Set([...targets(), ...found().filter((a) => a.loggedIn).map((a) => a.id)])])}>Tick all{find().trim() ? " found" : ""}</button>
                  <button type="button" class="link" onClick={() => keep([])}>Clear</button>
                </div>
              </Show>
              <div class="max-h-[184px] divide-y divide-line overflow-y-auto rounded-md border border-line">
                <For each={listed()}>
                  {(id) => {
                    const a = () => byId().get(id)!;
                    const on = () => chosen().has(id);
                    return (
                      <div class="flex h-[30px] items-center gap-2 px-2 text-[12px]">
                        <label class="flex cursor-pointer items-center gap-2">
                          <input type="checkbox" checked={on()} onChange={(e) => { togglePick(id); e.currentTarget.checked = on(); }} />
                          <span class={on() ? "text-bright" : "text-muted"}>{a()?.label}</span>
                        </label>
                        {!a()?.loggedIn && <span class="text-down">not logged in</span>}
                        {a()?.proxy.set && <span class="text-muted" title={a().proxy.status?.ip ? `Orders go out from ${a().proxy.status!.ip}` : "Through a proxy"}>via proxy</span>}
                        <Show when={on() && multi()}>
                          <label class="ml-auto flex items-center gap-1.5 text-muted">
                            <input class="input num !h-[22px] !w-[52px] !px-1.5 text-right" inputmode="numeric" value={lotsFor(id)} onInput={(e) => { const v = e.currentTarget.value; setLotsBy((x) => ({ ...x, [id]: v })); }} />lots
                          </label>
                        </Show>
                      </div>
                    );
                  }}
                </For>
                <Show when={found().length > listed().length}><div class="px-2 py-1 text-[12px] text-muted">{found().length - listed().length} more. Search to find one.</div></Show>
              </div>
            </div>
          </Show>

          <Show when={pieces().length > 1}><p class="num text-[12px] text-warn-ink" title={`Exchange limit ${max()} per order`}>Goes as {pieces().length} orders: {pieces().join(" + ")}</p></Show>
          <Show when={!props.window && option() && refPrice() > 0 && sendUnits() > 0}>
            <PremiumCalc under={contractOf(sel()!.symbol)?.under ?? sel()!.name} option={option()!} price={refPrice()} units={sendUnits()} lots={lots()} lot={sel()!.lot} accounts={multi() ? targets().length : 1} selling={!buy()} live={!(needsPrice() && num(d().price))} />
          </Show>
          <Show when={slOn() && !plan().error && sel() && refPrice() > 0 && perUnitRisk() > 0}>
            <RiskSizer perLot={perUnitRisk() * sel()!.lot} lots={lots()} accounts={multi() ? targets().length : 1}
              onUse={(n) => { set({ lots: String(n) }); setLotsBy({}); }} />
          </Show>
          <Show when={atRisk() > 0}>
            <p class="ticket-risk" title="From the entry price to the stop loss limit price. A fast market can fill worse than the limit, or not at all.">
              Loss if the stop fills at its limit <b class="num money text-down">Rs {inr(atRisk())}</b>
            </p>
          </Show>
          <Show when={short()}><p class="ticket-risk text-warn-ink">Costs more than your free cash of <b class="num money">Rs {inr(cash()!)}</b></p></Show>
          <ErrorBox error={formErr()} />
        </div>

        <footer class="flex min-h-[48px] items-center gap-3 border-t border-line bg-raised px-3 py-2">
          <div class="num min-w-0 flex-1 text-[12px] leading-snug text-muted money-line">
            <div>{d().otype === 0 ? "Approx." : "Value"} <b class="text-bright">{value() ? "Rs " + inr(value()) : "-"}</b></div>
            <div class="flex items-center gap-1.5">Margin <b class="text-bright">{margin() || "-"}</b>
              <button class="link disabled:opacity-40" disabled={!app.loggedIn || !sel()} onClick={checkMargin}>Check</button></div>
          </div>
          <button type="button" class="btn-ghost" disabled={!sel() || !units() || multi() || basket().length >= MOST_LEGS}
            title={multi() ? "Add the order with one account ticked. The basket's review box is where you choose the accounts" : basket().length >= MOST_LEGS ? `A basket holds ${MOST_LEGS} orders` : "Add this order to the basket, to send several together"} onClick={toBasket}>Add to basket</button>
          <Show when={app.loggedIn || multi()} fallback={<button class="btn-primary !h-[32px] !px-4" onClick={() => props.onLogin()}>Log in to trade</button>}>
            <button disabled={!sel() || busy() || cool()} onClick={submit} title={sel() ? action() : "Pick an instrument first"}
              class={`${buy() ? "btn-buy" : "btn-sell"} !h-[32px] min-w-[120px] !font-semibold`}>
              {busy() ? "Sending..." : cool() ? "Sent" : `${buy() ? "Buy" : "Sell"}${units() ? ` ${units()}` : ""}${multi() ? ` × ${targets().length}` : ""}`}
            </button>
          </Show>
        </footer>
      </section>
      </div>
      <Show when={!props.window}><Show when={side()} fallback={<button type="button" class="side-toggle justify-self-center" onClick={() => showSide(true)}><PanelRightOpen size={13} />Show details</button>}>
        <aside class="trade-side" aria-label="This contract">
          <button type="button" class="side-toggle" onClick={() => showSide(false)}><X size={13} />Close details</button>
          <Basket />
          <TradeSide sel={sel()} onPick={pick} />
          <Watchlist sel={sel()} onPick={pick} />
          <PriceAlerts sel={sel()} ltp={ltp()} />
        </aside>
      </Show></Show>

      <Show when={pending()} keyed>{(o) => <Review o={o} />}</Show>
      <Show when={dup()} keyed>
        {(x) => <ConfirmDialog title="Same order sent a moment ago" action="Yes, send it again" onClose={() => setDup(null)}
          onYes={() => { sending = false; send({ ...x.order, allow_duplicate: true }); }}
          body={`${x.text}\n\nThis may be a double click. Check the Orders page first. Send another identical order only if you really want two.`} />}
      </Show>
    </div>
  );
}
