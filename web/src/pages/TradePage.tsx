import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, asError, getAccount, inr, KIND, num, PRODUCT, productPairs, type ApiError, type Instr, type PlaceResult } from "../api";
import { useApp } from "../store";
import { useShown } from "../screen";
import { ContractName } from "../components/NoteDetail";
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
import { loadSl, saveSl, slPlan } from "../slmath";
import { ConfirmDialog } from "../components/Dialogs";
import { Badge, ErrorBox, NumBox, Seg } from "../components/ui";
import { Search, PanelRightOpen, X } from "lucide-react";

type Draft = { side: 0 | 1; product: number; otype: number; lots: string; price: string; trig: string; validity: number; tag: string };
// Market, Limit and Stop loss limit. There is no stop loss market order anywhere in this app.
const OTYPES = ["MARKET", "LIMIT", "STOPLOSS_LIMIT"];
const OLABEL = ["Market", "Limit", "Stop loss limit"];

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

const Readable = ({ symbol }: { symbol: string }) => { const c = contractOf(symbol); return c ? <ContractName c={c} code={symbol} /> : <>{symbol}</>; };

export default function TradePage({ onLogin }: { onLogin: () => void }) {
  const { loggedIn, session, log, good, fail, refresh } = useApp();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [sel, setSel] = useState<Instr | null>(() => { try { return JSON.parse(localStorage.getItem("ex-sel") ?? "null"); } catch { return null; } });
  const [d, setD] = useState<Draft>({ side: 0, product: 0, otype: 0, lots: "1", price: "", trig: "", validity: 0, tag: "" });
  const [formErr, setFormErr] = useState<ApiError | string | null>(null);
  const [margin, setMargin] = useState<string>("");
  const [pending, setPending] = useState<Record<string, unknown> | null>(null);
  const [dup, setDup] = useState<{ order: Record<string, unknown>; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [cool, setCool] = useState(false);
  const sending = useRef(false); // a second click before the first has finished does nothing
  // stop loss limit that goes out with the entry, placed the moment the entry fills
  const [slOn, setSlOn] = useState(false);
  const [slMode, setSlMode] = useState<"pct" | "price">("pct");
  const [slPct, setSlPct] = useState(loadSl().pct);
  const [slPrice, setSlPrice] = useState("");
  const [slGap, setSlGap] = useState(loadSl().gap);
  const box = useRef<HTMLDivElement>(null);
  // ---- several accounts: one order, sent to each chosen account through its own login and proxy
  const accts = useAccounts().data ?? [];
  const active = getAccount();
  const [picked, setPicked] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("ex-picked") ?? "[]"); } catch { return []; } });
  const [lotsBy, setLotsBy] = useState<Record<string, string>>({});
  // the contracts picked lately, one click away
  const [recent, setRecent] = useState<Instr[]>(() => { try { const r = JSON.parse(localStorage.getItem("ex-recent") ?? "[]"); return Array.isArray(r) ? r : []; } catch { return []; } });
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setFormErr(null); setMargin(""); };

  const dq = useDebounced(q.trim(), 160);
  const hits = useQuery({ queryKey: ["search", dq], queryFn: () => api.search(dq), enabled: dq.length >= 2, retry: false, staleTime: 60_000 });
  useEffect(() => setCursor(0), [dq]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  // live price from the market data feed; the plain request is only a fallback until the first tick arrives
  useEffect(() => { want("ticket", sel ? [{ exchange: sel.exchange, token: sel.token }] : []); }, [sel]);
  const tick = useLtp(sel?.exchange, sel?.token);
  const ltpQ = useQuery({ queryKey: ["ltp", sel?.token], queryFn: () => api.ltp(sel!), subscribed: useShown(), enabled: loggedIn && !!sel && !tick, refetchInterval: 3000, retry: false });
  const ltp = tick ?? num(ltpQ.data?.ltp);

  const pick = (i: Instr) => {
    setSel(i); setQ(""); setOpen(false); setD((x) => ({ ...x, product: 0 })); setMargin(""); setFormErr(null);
    localStorage.setItem("ex-sel", JSON.stringify(i));
    const next = [i, ...recent.filter((r) => r.token !== i.token || r.exchange !== i.exchange)].slice(0, 6);
    setRecent(next); localStorage.setItem("ex-recent", JSON.stringify(next));
  };

  /** done with this contract: an empty ticket again */
  const clear = () => {
    setSel(null); localStorage.removeItem("ex-sel"); setQ(""); setMargin(""); setFormErr(null); setSlOn(false); setSlPrice("");
    setD((x) => ({ ...x, lots: "1", price: "", trig: "", tag: "" }));
  };
  // the panels beside the ticket can be put away
  const [side, setSide] = useState(() => localStorage.getItem("ex-trade-side") !== "off");
  const showSide = (on: boolean) => { setSide(on); localStorage.setItem("ex-trade-side", on ? "on" : "off"); };

  const lots = num(d.lots);
  const lotsOk = lots >= 1 && Number.isInteger(lots);
  const units = sel && lotsOk ? lots * sel.lot : 0;
  const pairs = productPairs(sel?.exchange ?? "NSE");
  const needsPrice = d.otype >= 1;
  const needsTrig = d.otype === 2;
  const buy = d.side === 0;
  const known = picked.filter((id) => accts.some((a) => a.id === id));
  const targets = known.length ? known : [active];
  const multi = targets.length > 1 || targets[0] !== active;
  const lotsFor = (id: string) => (lotsBy[id] ?? d.lots);
  const unitsFor = (id: string) => (sel && num(lotsFor(id)) >= 1 && Number.isInteger(num(lotsFor(id))) ? num(lotsFor(id)) * sel.lot : 0);
  const notReady = multi ? targets.filter((id) => !accts.find((a) => a.id === id)?.loggedIn) : [];
  const togglePick = (id: string) => {
    const base = known.length ? known : [active];
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    const keepAtLeast = next.length ? next : [active];
    setPicked(keepAtLeast); localStorage.setItem("ex-picked", JSON.stringify(keepAtLeast));
  };
  const order = useMemo(() => !sel ? null : {
    exchange: sel.exchange, tradingsymbol: sel.symbol, symboltoken: sel.token,
    transactiontype: buy ? "BUY" : "SELL", ordertype: OTYPES[d.otype], producttype: pairs[Math.min(d.product, 1)][1],
    duration: d.validity === 0 ? "DAY" : "IOC", quantity: units, price: d.price, triggerprice: d.trig, ordertag: d.tag,
  }, [sel, d, units, pairs, buy]);

  const refPrice = needsPrice && num(d.price) ? num(d.price) : ltp;
  const value = units && refPrice ? units * refPrice : 0;

  // ---- split into the exchange's per-order limit
  const max = sel?.max_qty ?? 0;
  const pieces = units && max && units > max ? [...Array(Math.floor(units / max)).fill(max), ...(units % max ? [units % max] : [])] as number[] : units ? [units] : [];

  // ---- stop loss limit: trigger from % or price, limit = trigger +/- the gap you set
  const plan = slPlan({ entryIsBuy: buy, ref: refPrice, mode: slMode, pct: slPct, price: slPrice, gap: slGap, tick: sel?.tick ?? 0.05 });
  // what the stop loss would cost if it fills at its limit price, over every account the order goes to
  const sendUnits = multi ? targets.reduce((s, id) => s + unitsFor(id), 0) : units;
  const atRisk = slOn && !plan.error && refPrice && sendUnits ? Math.max(0, buy ? refPrice - plan.limit : plan.limit - refPrice) * sendUnits : 0;
  // buying an option costs its whole premium, so it can be checked against free cash before the broker refuses it
  const cash = useFunds().data?.cash;
  const short = !multi && buy && !!sel && /(CE|PE)$/.test(sel.symbol) && cash !== undefined && value > cash;
  const option = sel ? optionOf(sel.symbol, sel.strike) : null;
  const basket = useBasket();
  /** the order on the ticket goes into the basket instead of out to the exchange */
  const toBasket = async () => {
    if (!order || !sel || !units) return;
    const stop = blocked(lots);
    if (stop) return setFormErr({ code: "GUARD", title: "Blocked by your own limit", message: stop, hint: "", broker: "" });
    if (slOn && plan.error) return setFormErr({ code: "INPUT", title: "Check the stop loss", message: plan.error, hint: "", broker: "" });
    const full = slOn && !plan.error ? { ...order, sl: { trigger: plan.trigger.toFixed(2), price: plan.limit.toFixed(2) } } : order;
    try {
      await api.check(order);
      addLeg({ symbol: sel.symbol, side: buy ? "BUY" : "SELL", qty: units, lot: sel.lot, strike: sel.strike, exchange: sel.exchange, token: sel.token, price: needsPrice ? num(d.price) : 0, order: full });
      showSide(true);
    } catch (e) { setFormErr(asError(e)); }
  };
  const slSpec = slOn && !plan.error ? { trigger: plan.trigger.toFixed(2), price: plan.limit.toFixed(2) } : null;

  // the button says exactly what will happen
  const priceText = d.otype === 0 ? "at market" : d.otype === 1 ? `at ${num(d.price) ? inr(num(d.price)) : "your price"}` : `at ${num(d.price) ? inr(num(d.price)) : "your price"}, trigger ${num(d.trig) ? inr(num(d.trig)) : "?"}`;
  const opt = /(CE|PE)$/.exec(sel?.symbol ?? "");
  const contract = !sel ? "" : opt && sel.strike > 0 ? `${sel.name} ${sel.strike} ${opt[1]}` : sel.symbol;
  const action = `${buy ? "Buy" : "Sell"} ${units || ""} ${contract} ${priceText}`.replace(/\s+/g, " ");

  const checkOnly = async () => {
    try { await api.check(order); return true; } catch (e) { setFormErr(asError(e)); return false; }
  };
  /** Every order is reviewed before it goes out. */
  const submit = async () => {
    if (!order || sending.current) return;
    if (!lotsOk) return setFormErr({ code: "INPUT", title: "Check what you entered", message: "Enter the number of lots as a whole number, 1 or more.", hint: "", broker: "" });
    if (slOn && plan.error) return setFormErr({ code: "INPUT", title: "Check the stop loss", message: plan.error, hint: "", broker: "" });
    // The review box opens at once. The server's check runs while you read it; if it finds a mistake the box closes with the reason.
    if (multi) {
      if (notReady.length) return setFormErr({ code: "INPUT", title: "Some accounts are not logged in", message: `Log in ${notReady.map((id) => accts.find((a) => a.id === id)?.label ?? id).join(", ")} first (Accounts page), or untick ${notReady.length > 1 ? "them" : "it"}.`, hint: "", broker: "" });
      const bad = targets.filter((id) => !unitsFor(id));
      if (bad.length) return setFormErr({ code: "INPUT", title: "Check the lots", message: `Enter whole lots, 1 or more, for ${bad.map((id) => accts.find((a) => a.id === id)?.label ?? id).join(", ")}.`, hint: "", broker: "" });
    }
    const stop = blocked(multi ? Math.max(...targets.map((id) => num(lotsFor(id)))) : lots);
    if (stop) return setFormErr({ code: "GUARD", title: "Blocked by your own limit", message: stop, hint: "", broker: "" });
    const full = { ...(slSpec ? { ...order, sl: slSpec } : order), ...(multi ? { _accounts: targets } : {}) };
    setPending(full);
    api.check(order).catch((e) => { setPending(null); setFormErr(asError(e)); });
  };
  const send = async (o: Record<string, unknown>) => {
    if (sending.current) return;
    sending.current = true; setBusy(true);
    try {
      if (slOn) saveSl({ pct: slPct, gap: slGap });
      if (Array.isArray(o._accounts)) {
        const { _accounts, sl, ...rest } = o as Record<string, unknown> & { _accounts: string[] };
        const qty = Object.fromEntries(_accounts.map((id) => [id, unitsFor(id)]));
        const m = await api.multiPlace({ accounts: _accounts, order: rest, sl, qty });
        const name = (id: string) => accts.find((a) => a.id === id)?.label ?? id;
        const bad = m.results.filter((x) => !x.ok || x.data?.error);
        const lines = m.results.filter((x) => x.ok && !x.data?.error).map((x) => `${x.label}: order ${x.data?.orders.map((y) => y.orderid).join(", ")}`);
        if (m.sent) good(`Sent to ${m.sent} of ${m.results.length} accounts`, `${rest.transactiontype} ${rest.tradingsymbol}\n${lines.join("\n")}`);
        for (const x of bad) {
          const e = x.error ?? x.data?.error;
          if (e) fail({ ...e, title: `${name(x.account)}: ${e.title}`, hint: e.hint });
        }
        refresh(); qc.invalidateQueries({ queryKey: ["book"] });
        return;
      }
      const r: PlaceResult = await api.place(o);
      const ids = r.orders.map((x) => x.orderid).join(", ");
      const what = `${o.transactiontype === "BUY" ? "Buy" : "Sell"} ${o.quantity} ${o.tradingsymbol}`;
      if (r.error) {
        fail({ ...r.error, title: `Only ${r.orders.length} order${r.orders.length > 1 ? "s" : ""} confirmed. ${r.unsent} units ${r.unsure ? "may or may not have gone" : "were NOT sent"}`, message: `${r.error.title}. ${r.error.message}`, hint: `Sent: ${ids}. Check the Orders page, then send the rest again.` });
      } else {
        const lines = [
          what,
          `Order number${r.orders.length > 1 ? "s" : ""} ${ids}.`,
          `Angel One answered in ${r.total_ms} ms${r.sliced ? ` for all ${r.orders.length} pieces (${r.orders.map((x) => x.qty).join(" + ")})` : ""}.`,
          ...(r.sl_armed ? ["The stop loss limit goes in the moment the entry fills."] : []),
        ];
        good(r.sliced ? `Sent as ${r.orders.length} orders` : "Order sent", lines.join("\n"));
      }
      refresh(); qc.invalidateQueries({ queryKey: ["book"] });
    } catch (e) {
      const x = asError(e);
      if (x.code === "DUPLICATE") setDup({ order: o, text: x.message }); else fail(e);
    } finally {
      setBusy(false); setCool(true);
      setTimeout(() => { sending.current = false; setCool(false); }, 1500);
    }
  };
  const checkMargin = async () => {
    if (!order) return;
    if (!(await checkOnly())) return;
    setMargin("Checking...");
    try { setMargin("Rs " + inr((await api.margin(order)).required)); } catch (e) { setMargin(""); fail(e); }
  };

  const tone = buy ? "buy" : "sell";
  const list = hits.data ?? [];
  const onKey = (e: React.KeyboardEvent) => {
    if (!list.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); pick(list[cursor]); }
    if (e.key === "Escape") setOpen(false);
  };

  return (
    <div className={`page trade-grid ${side ? "" : "alone"}`}>
      <div className="min-w-0">
      {/* ---------- search */}
      <div className="relative mb-2" ref={box}>
        <label className="flex h-[32px] items-center gap-2 rounded-md border border-line-strong bg-field px-2.5 focus-within:border-focus">
          <Search size={14} aria-hidden className="text-muted" />
          <input className="min-w-0 flex-1 bg-transparent text-[13px] text-bright outline-none placeholder:text-muted" value={q} placeholder="Search instrument, for example NIFTY 26000 CE" aria-label="Search instrument" autoComplete="off" spellCheck={false}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
        </label>
        {open && dq.length >= 2 && (
          <div className="panel absolute left-0 right-0 top-full z-20 mt-1 max-h-[300px] overflow-y-auto !border-line-strong shadow-pop">
            {hits.isError ? <div className="px-3 py-3 text-muted">{asError(hits.error).message}</div> :
              hits.isLoading ? <div className="px-3 py-3 text-muted">Searching...</div> :
              !list.length ? <div className="px-3 py-3 text-muted">Nothing matches. Try fewer words.</div> :
              list.map((i, n) => (
                <button key={i.exchange + i.token} onMouseEnter={() => setCursor(n)} onClick={() => pick(i)}
                  className={`flex w-full items-center gap-3 border-b border-line px-3 py-1.5 text-left ${n === cursor ? "bg-active" : ""}`}>
                  <span className="min-w-0 flex-1">
                    <span className="num block truncate font-medium text-bright"><Readable symbol={i.symbol} /></span>
                    <span className="block truncate text-[11px] text-muted">{i.name}{i.expiry ? `  expiry ${i.expiry}  lot ${i.lot}` : ""}</span>
                  </span>
                  <Badge tone="muted">{i.exchange}</Badge>
                </button>
              ))}
          </div>
        )}
        {recent.length > 0 && (
          <div className="recents" aria-label="Recent instruments">
            {recent.map((r) => (
              <button key={r.exchange + r.token} type="button" aria-pressed={sel?.token === r.token && sel.exchange === r.exchange} onClick={() => pick(r)}>
                <Readable symbol={r.symbol} />
              </button>
            ))}
          </div>
        )}
        {session?.scripNote && <div className="mt-1 text-[11px] text-muted">{session.scripNote}</div>}
      </div>

      {/* ---------- order window */}
      <section className="panel overflow-hidden !border-line-strong shadow-pop">
        <header className={`flex min-h-[48px] items-center gap-3 px-3 py-2 text-on-fill ${buy ? "bg-buy-fill" : "bg-sell-fill"}`}>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold leading-tight">{sel ? contract : "No instrument chosen"}</div>
            <div className="mt-0.5 truncate text-[11px] leading-tight opacity-80">{sel ? `${sel.exchange}${sel.expiry ? ` · ${sel.expiry}` : ""} · lot ${sel.lot}` : "Search above to start"}{sel && <DaysLeft expiry={sel.expiry} />}</div>
          </div>
          {sel && <div className="num text-[16px] font-semibold">{ltp ? inr(ltp) : loggedIn ? "..." : "-"}</div>}
          <div className="flex overflow-hidden rounded-md bg-black/25 p-0.5" role="group" aria-label="Side">
            {(["Buy", "Sell"] as const).map((x, i) => (
              <button key={x} type="button" onClick={() => set({ side: i as 0 | 1 })} aria-pressed={d.side === i}
                className={`h-[22px] w-[40px] rounded-sm text-[12px] font-semibold ${d.side === i ? "bg-on-fill text-black" : "text-on-fill opacity-75 hover:opacity-100"}`}>{x}</button>
            ))}
          </div>
          {sel && <button type="button" className="ticket-close" aria-label="Close this contract" title="Close this contract" onClick={clear}><X size={15} aria-hidden /></button>}
        </header>

        <div className="space-y-3 p-3">
          <div className="grid grid-cols-2 gap-2">
            <div><span className="label">Product</span>
              <Seg value={d.product} onChange={(v) => set({ product: v })} items={pairs.map((p, i) => ({ id: i, label: p[0] }))} /></div>
            <div><span className="label">Validity</span>
              <Seg value={d.validity} onChange={(v) => set({ validity: v })} items={[{ id: 0, label: "Day", hint: "Stays open until the market closes" }, { id: 1, label: "IOC", hint: "Fills what it can right now and cancels the rest" }]} /></div>
          </div>

          <div className="grid grid-cols-3 items-start gap-2">
            <div><span className="label">Lots</span>
              <NumBox label="Lots" value={d.lots} onChange={(v) => set({ lots: v })} step={1} min={1} />
              <div className="quick-lots" role="group" aria-label="Quick lots">
                {[1, 2, 5, 10].map((n) => <button key={n} type="button" aria-pressed={d.lots === String(n)} title={sel ? `${n} lot${n > 1 ? "s" : ""} = ${n * sel.lot} qty` : undefined} onClick={() => set({ lots: String(n) })}>{n}</button>)}
              </div>
              {sel && <span className="num mt-1 block text-[11px] text-muted">{lotsOk ? `= ${units} qty` : `1 lot = ${sel.lot}`}</span>}</div>
            <div className={needsPrice ? "" : "opacity-45"}><span className="label">{d.otype === 2 ? "Limit price" : "Price"}</span>
              {needsPrice
                ? <NumBox label="Price" value={d.price} onChange={(v) => set({ price: v })} step={sel?.tick || 0.05} seed={ltp} />
                : <div className="flex h-[30px] items-center justify-end rounded-md border border-line-strong px-2 text-[12px] text-muted">Market</div>}</div>
            <div className={needsTrig ? "" : "opacity-45"}><span className="label">Trigger</span>
              {needsTrig
                ? <NumBox label="Trigger price" value={d.trig} onChange={(v) => set({ trig: v })} step={sel?.tick || 0.05} seed={ltp} />
                : <div className="flex h-[30px] items-center justify-end rounded-md border border-line-strong px-2 text-[12px] text-muted">-</div>}</div>
          </div>

          <div><span className="label">Order type</span>
            <Seg value={d.otype} onChange={(v) => set({ otype: v })} items={OLABEL.map((l, i) => ({ id: i, label: l }))} /></div>

          <div className="flex items-center justify-between gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-bright" title="Placed the moment your entry fills, for exactly the quantity that filled">
              <input type="checkbox" checked={slOn} onChange={(e) => { setSlOn(e.target.checked); setFormErr(null); }} />
              Stop loss
            </label>
            <input className="h-[26px] w-[160px] rounded-md border border-line-strong bg-field px-2 text-[12px] text-bright outline-none placeholder:text-muted focus:border-focus" value={d.tag} maxLength={19} aria-label="Tag" placeholder="Tag (optional)" onChange={(e) => set({ tag: e.target.value })} />
          </div>

          {slOn && (
            <div className="space-y-2 rounded-md border border-line bg-raised p-2">
              <div className="grid grid-cols-3 gap-2">
                <div><span className="label">Set by</span>
                  <Seg value={slMode === "pct" ? 0 : 1} onChange={(v) => setSlMode(v === 0 ? "pct" : "price")} items={[{ id: 0, label: "%" }, { id: 1, label: "Price" }]} /></div>
                {slMode === "pct"
                  ? <div><span className="label">Distance</span><NumBox label="Distance percent" value={slPct} onChange={setSlPct} step={1} unit="%" /></div>
                  : <div><span className="label">Trigger</span><NumBox label="Stop loss trigger price" value={slPrice} onChange={setSlPrice} step={sel?.tick || 0.05} seed={ltp} /></div>}
                <div title="Rupees between the trigger and the limit. A bigger gap fills more easily in a fast move"><span className="label">Gap (Rs)</span>
                  <NumBox label="Gap in rupees" value={slGap} onChange={setSlGap} step={0.5} placeholder="e.g. 5" /></div>
              </div>
              {plan.error && (slGap || slPrice)
                ? <p className="text-[12px] text-down">{plan.error}</p>
                : <p className="num text-[12px] text-muted">{buy ? "Sells" : "Buys back"} at trigger <b className="text-bright">{plan.trigger ? inr(plan.trigger) : "-"}</b>, limit <b className="text-bright">{plan.limit ? inr(plan.limit) : "-"}</b></p>}
            </div>
          )}

          {accts.length > 1 && (
            <div>
              <span className="label">Send to</span>
              <div className="max-h-[184px] divide-y divide-line overflow-y-auto rounded-md border border-line">
                {accts.map((a) => {
                  const on = targets.includes(a.id);
                  return (
                    <div key={a.id} className="flex h-[30px] items-center gap-2 px-2 text-[12px]">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input type="checkbox" checked={on} onChange={() => togglePick(a.id)} />
                        <span className={on ? "text-bright" : "text-muted"}>{a.label}</span>
                      </label>
                      {!a.loggedIn && <span className="text-down">not logged in</span>}
                      {a.proxy.set && <span className="text-muted" title={a.proxy.status?.ip ? `Orders go out from ${a.proxy.status.ip}` : "Through a proxy"}>via proxy</span>}
                      {on && multi && (
                        <label className="ml-auto flex items-center gap-1.5 text-muted">
                          <input className="input num !h-[22px] !w-[52px] !px-1.5 text-right" inputMode="numeric" value={lotsFor(a.id)} onChange={(e) => setLotsBy((x) => ({ ...x, [a.id]: e.target.value }))} />lots
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {pieces.length > 1 && <p className="num text-[12px] text-warn-ink" title={`Exchange limit ${max} per order`}>Goes as {pieces.length} orders: {pieces.join(" + ")}</p>}
          {option && refPrice > 0 && sendUnits > 0 && (
            <PremiumCalc under={contractOf(sel!.symbol)?.under ?? sel!.name} option={option} price={refPrice} units={sendUnits} lots={lots} lot={sel!.lot} accounts={multi ? targets.length : 1} selling={!buy} live={!(needsPrice && num(d.price))} />
          )}
          {slOn && !plan.error && sel && refPrice > 0 && (buy ? refPrice - plan.limit : plan.limit - refPrice) > 0 && (
            <RiskSizer perLot={(buy ? refPrice - plan.limit : plan.limit - refPrice) * sel.lot} lots={lots} accounts={multi ? targets.length : 1}
              onUse={(n) => { set({ lots: String(n) }); setLotsBy({}); }} />
          )}
          {atRisk > 0 && (
            <p className="ticket-risk" title="From the entry price to the stop loss limit price. A fast market can fill worse than the limit, or not at all.">
              Loss if the stop fills at its limit <b className="num money text-down">Rs {inr(atRisk)}</b>
            </p>
          )}
          {short && <p className="ticket-risk text-warn-ink">Costs more than your free cash of <b className="num money">Rs {inr(cash!)}</b></p>}
          <ErrorBox error={formErr} />
        </div>

        <footer className="flex min-h-[48px] items-center gap-3 border-t border-line bg-raised px-3 py-2">
          <div className="num min-w-0 flex-1 text-[12px] leading-snug text-muted money-line">
            <div>{d.otype === 0 ? "Approx." : "Value"} <b className="text-bright">{value ? "Rs " + inr(value) : "-"}</b></div>
            <div className="flex items-center gap-1.5">Margin <b className="text-bright">{margin || "-"}</b>
              <button className="link disabled:opacity-40" disabled={!loggedIn || !sel} onClick={checkMargin}>Check</button></div>
          </div>
          <button type="button" className="btn-ghost" disabled={!sel || !units || multi || basket.length >= MOST_LEGS}
            title={multi ? "A basket goes to the account on screen only: tick just that one under Send to" : basket.length >= MOST_LEGS ? `A basket holds ${MOST_LEGS} orders` : "Add this order to the basket, to send several together"} onClick={toBasket}>Add to basket</button>
          {!loggedIn && !multi ? (
            <button className="btn-primary !h-[32px] !px-4" onClick={onLogin}>Log in to trade</button>
          ) : (
            <button disabled={!sel || busy || cool} onClick={submit} title={sel ? action : "Pick an instrument first"}
              className={`${tone === "buy" ? "btn-buy" : "btn-sell"} !h-[32px] min-w-[120px] !font-semibold`}>
              {busy ? "Sending..." : cool ? "Sent" : `${buy ? "Buy" : "Sell"}${units ? ` ${units}` : ""}${multi ? ` × ${targets.length}` : ""}`}
            </button>
          )}
        </footer>
      </section>
      </div>
      {side ? (
        <aside className="trade-side" aria-label="This contract">
          <button type="button" className="side-toggle" onClick={() => showSide(false)}><X size={13} aria-hidden />Close details</button>
          <Basket />
        <TradeSide sel={sel} onPick={pick} />
        <Watchlist sel={sel} onPick={pick} />
          <PriceAlerts sel={sel} ltp={ltp} />
        </aside>
      ) : (
        <button type="button" className="side-toggle justify-self-center" onClick={() => showSide(true)}><PanelRightOpen size={13} aria-hidden />Show details</button>
      )}

      {pending && (
        <ConfirmDialog tone={pending.transactiontype === "BUY" ? "buy" : "sell"} title={`${pending.transactiontype === "BUY" ? "Buy" : "Sell"} ${pending.tradingsymbol}`} action={Array.isArray(pending._accounts) ? `Send to ${(pending._accounts as string[]).length} accounts` : `Send ${pieces.length > 1 ? pieces.length + " orders " : ""}to exchange`}
          onClose={() => setPending(null)} onYes={() => send(pending)}
          body={<>
            <div className={`mb-3 text-[15px] ${pending.transactiontype === "BUY" ? "text-buy" : "text-sell"}`}>{pending.transactiontype === "BUY" ? "Buy" : "Sell"} {String(pending.quantity)} units</div>
            {KIND[String(pending.ordertype)]}{num(pending.price) > 0 ? ` at ${inr(num(pending.price))}` : ""}{num(pending.triggerprice) > 0 ? `, trigger ${inr(num(pending.triggerprice))}` : ""}
            {"\n"}{PRODUCT[String(pending.producttype)]}, {pending.duration === "DAY" ? "valid for the day" : "immediate or cancel"}
            {Array.isArray(pending._accounts) ? `\n\nTo ${(pending._accounts as string[]).length} accounts:\n` + (pending._accounts as string[]).map((id) => `${accts.find((a) => a.id === id)?.label ?? id}: ${unitsFor(id)} units (${lotsFor(id)} lots)`).join("\n") : ""}
            {pieces.length > 1 && !Array.isArray(pending._accounts) ? `\nSent as ${pieces.length} orders: ${pieces.join(" + ")} (exchange limit ${max} per order)` : ""}
            {pending.sl ? `\nThen the moment it fills: stop loss limit, trigger ${inr(num((pending.sl as { trigger: string }).trigger))}, limit ${inr(num((pending.sl as { price: string }).price))}, for the filled quantity` : ""}
            {"\n\n"}<span className="text-muted">This goes straight to the exchange.</span>
          </>} />
      )}
      {dup && (
        <ConfirmDialog title="Same order sent a moment ago" action="Yes, send it again" onClose={() => setDup(null)}
          onYes={() => { const o = dup.order; setDup(null); sending.current = false; send({ ...o, allow_duplicate: true }); }}
          body={`${dup.text}\n\nThis may be a double click. Check the Orders page first. Send another identical order only if you really want two.`} />
      )}
    </div>
  );
}
