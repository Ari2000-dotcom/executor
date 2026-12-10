import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, asError, getAccount, inr, KIND, num, PRODUCT, productPairs, type ApiError, type Instr, type PlaceResult } from "../api";
import { useApp } from "../store";
import { useAccounts } from "../hooks";
import { useLtp } from "../ticks";
import { loadSl, saveSl, slPlan } from "../slmath";
import { ConfirmDialog } from "../components/Dialogs";
import { Px } from "../components/Px";
import { Badge, ErrorBox } from "../components/ui";

type Draft = { side: 0 | 1; product: number; otype: number; lots: string; price: string; trig: string; validity: number; tag: string };
// Market, Limit and Stop loss limit. There is no stop loss market order anywhere in this app.
const OTYPES = ["MARKET", "LIMIT", "STOPLOSS_LIMIT"];
const OLABEL = ["Market", "Limit", "Stop loss limit"];

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export default function TradePage({ onLogin }: { onLogin: () => void }) {
  const { loggedIn, session, log, good, fail, refresh, logs } = useApp();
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
  useEffect(() => { if (loggedIn && sel) api.watch([{ exchange: sel.exchange, token: sel.token }]).catch(() => {}); }, [loggedIn, sel]);
  const tick = useLtp(sel?.exchange, sel?.token);
  const ltpQ = useQuery({ queryKey: ["ltp", sel?.token], queryFn: () => api.ltp(sel!), enabled: loggedIn && !!sel && !tick, refetchInterval: 3000, retry: false });
  const ltp = tick ?? num(ltpQ.data?.ltp);

  const pick = (i: Instr) => {
    setSel(i); setQ(""); setOpen(false); setD((x) => ({ ...x, product: 0 })); setMargin(""); setFormErr(null);
    localStorage.setItem("ex-sel", JSON.stringify(i));
  };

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
  const slSpec = slOn && !plan.error ? { trigger: plan.trigger.toFixed(2), price: plan.limit.toFixed(2) } : null;

  const typeText = d.otype === 0 ? " at the market price" : d.otype === 1 ? ` at ${num(d.price) ? inr(num(d.price)) : "your limit price"} or better` :
    ` with limit ${num(d.price) ? inr(num(d.price)) : "?"} once ${num(d.trig) ? inr(num(d.trig)) : "the trigger price"} is touched`;
  const sentence = !sel ? "Pick an instrument to start." :
    `${buy ? "Buy" : "Sell"} ${lotsOk ? `${units} units` : "?"} of ${sel.symbol}${typeText}. ${pairs[Math.min(d.product, 1)][0]}, ${d.validity === 0 ? "valid for the day" : "immediate or cancel"}.` +
    (slOn && plan.trigger && plan.limit ? ` The moment it fills, a stop loss limit goes in: trigger ${inr(plan.trigger)}, limit ${inr(plan.limit)}.` : "");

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
      const what = `${o.transactiontype} ${o.quantity} ${o.tradingsymbol}`;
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

  const list = hits.data ?? [];
  const onKey = (e: React.KeyboardEvent) => {
    if (!list.length) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); pick(list[cursor]); }
    if (e.key === "Escape") setOpen(false);
  };

  return (
    <div className="page mx-auto grid max-w-[1400px] gap-5 px-6 pb-10 pt-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-5">
        {/* ---------- instrument */}
        <section className="card" ref={box}>
          <div className="sect mb-3">Instrument</div>
          <div className="relative">
            <input className="input" value={q} placeholder="Search, for example NIFTY 26000 CE, BANKNIFTY FUT or SBIN" autoComplete="off" spellCheck={false}
              onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
            {open && dq.length >= 2 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-[320px] overflow-y-auto rounded-[8px] border border-line-input bg-[#2d2d2d] p-1 shadow-2xl">
                {hits.isError ? <div className="px-3 py-3 text-[13px] text-muted">{asError(hits.error).message}</div> :
                  hits.isLoading ? <div className="px-3 py-3 text-[13px] text-muted">Searching...</div> :
                  !list.length ? <div className="px-3 py-3 text-[13px] text-muted">Nothing matches. Try fewer words.</div> :
                  list.map((i, n) => (
                    <button key={i.exchange + i.token} onMouseEnter={() => setCursor(n)} onClick={() => pick(i)}
                      className={`flex w-full items-center gap-3 rounded-[5px] px-3 py-1.5 text-left ${n === cursor ? "bg-sel" : ""}`}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] text-bright">{i.symbol}</span>
                        <span className="block truncate text-xs text-muted">{i.name}{i.expiry ? `  expiry ${i.expiry}  lot ${i.lot}` : ""}</span>
                      </span>
                      <Badge tone="muted">{i.exchange}</Badge>
                    </button>
                  ))}
              </div>
            )}
          </div>
          {session?.scripNote && <div className="mt-2 text-xs text-muted">{session.scripNote}</div>}
          {sel && (
            <div className="mt-4 flex items-end justify-between gap-4 rounded-[8px] bg-bg px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>{sel.symbol}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                  <Badge tone="accent">{sel.exchange}</Badge><span>{sel.name}</span>
                  {sel.expiry && <span>expiry {sel.expiry}</span>}{sel.strike > 0 && <span>strike {sel.strike}</span>}<span>lot {sel.lot}</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs text-muted">Last price</div>
                <div className="text-[24px] text-bright" style={{ letterSpacing: "-0.01em" }}>{ltp ? <Px value={ltp} /> : loggedIn ? "..." : "-"}</div>
              </div>
            </div>
          )}
        </section>

        {/* ---------- order */}
        <section className="card space-y-4">
          <div className="sect">Order</div>
          <div className="grid grid-cols-2 gap-2">
            {(["Buy", "Sell"] as const).map((s, i) => {
              const on = d.side === i;
              return (
                <button key={s} onClick={() => set({ side: i as 0 | 1 })}
                  className={`h-[44px] rounded-[8px] border text-[14px] transition-colors ${on ? (i === 0 ? "border-up/50 bg-up/15 text-up" : "border-down/50 bg-down/15 text-down") : "border-line-input text-muted hover:bg-panel2"}`}>{s}</button>
              );
            })}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><span className="label">Product</span>
              <Seg3 value={d.product} onChange={(v) => set({ product: v })} items={pairs.map((p, i) => ({ id: i, label: p[0] }))} /></div>
            <div><span className="label">Order type</span>
              <Seg3 value={d.otype} onChange={(v) => set({ otype: v })} items={OLABEL.map((l, i) => ({ id: i, label: l }))} /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label><span className="label">Lots</span>
              <input className="input num" value={d.lots} inputMode="numeric" onChange={(e) => set({ lots: e.target.value })} />
              <span className="mt-1 block text-xs text-muted">{sel ? (lotsOk ? `${units} units, lot size ${sel.lot}` : `1 lot = ${sel.lot} units`) : "Pick an instrument"}</span></label>
            {needsPrice && <label><span className="label">{d.otype === 2 ? "Limit price" : "Price"}</span>
              <input className="input num" value={d.price} inputMode="decimal" onChange={(e) => set({ price: e.target.value })} />
              <span className="mt-1 block text-xs text-muted">{sel ? `tick ${sel.tick}` : ""}</span></label>}
            {needsTrig && <label><span className="label">Trigger price</span>
              <input className="input num" value={d.trig} inputMode="decimal" onChange={(e) => set({ trig: e.target.value })} /></label>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><span className="label">Validity</span>
              <Seg3 value={d.validity} onChange={(v) => set({ validity: v })} items={[{ id: 0, label: "Day" }, { id: 1, label: "IOC" }]} />
              <span className="mt-1 block text-xs text-muted">{d.validity === 0 ? "Stays open until the market closes." : "IOC fills what it can right now and cancels the rest."}</span></div>
            <label><span className="label">Tag (optional)</span>
              <input className="input" value={d.tag} maxLength={19} placeholder="under 20 characters" onChange={(e) => set({ tag: e.target.value })} /></label>
          </div>
        </section>

        {/* ---------- stop loss with the entry */}
        <section className="card space-y-3">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={slOn} onChange={(e) => { setSlOn(e.target.checked); setFormErr(null); }} className="accent-[#3794ff]" />
            <span className="sect">Stop loss limit with this order</span>
          </label>
          {!slOn ? <p className="text-xs text-muted">Angel One has no single call for an entry plus a stop loss. Switch this on and Executor listens for the fill on the live order feed and places the stop loss limit order the moment the fill is reported, for exactly the quantity that filled.</p> : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><span className="label">Set the trigger by</span>
                  <Seg3 value={slMode === "pct" ? 0 : 1} onChange={(v) => setSlMode(v === 0 ? "pct" : "price")} items={[{ id: 0, label: "% from entry" }, { id: 1, label: "Price" }]} /></div>
                {slMode === "pct"
                  ? <label><span className="label">Distance %</span><input className="input num" value={slPct} inputMode="decimal" onChange={(e) => setSlPct(e.target.value)} /></label>
                  : <label><span className="label">Trigger price</span><input className="input num" value={slPrice} inputMode="decimal" onChange={(e) => setSlPrice(e.target.value)} /></label>}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <label><span className="label">Gap in rupees</span>
                  <input className="input num" value={slGap} placeholder="for example 5" inputMode="decimal" onChange={(e) => setSlGap(e.target.value)} />
                  <span className="mt-1 block text-xs text-muted">Trigger to limit</span></label>
                <div><span className="label">Trigger</span><div className="num flex h-[34px] items-center rounded-[6px] bg-bg px-2.5 text-bright">{plan.trigger ? inr(plan.trigger) : "-"}</div></div>
                <div><span className="label">Limit</span><div className="num flex h-[34px] items-center rounded-[6px] bg-bg px-2.5 text-bright">{plan.limit ? inr(plan.limit) : "-"}</div></div>
              </div>
              <p className="text-xs text-muted">The stop loss is a {buy ? "SELL" : "BUY"} stop loss limit. If the price jumps past the trigger it can only fill between the trigger and the limit, so a bigger gap fills more easily in a fast move and a smaller gap protects the price. Example: sold at 10, 50% gives trigger 15, a gap of 5 gives limit 20.</p>
              {plan.error && (slGap || slPrice) && <p className="text-xs text-down">{plan.error}</p>}
            </>
          )}
        </section>
      </div>

      {/* ---------- rail */}
      <aside className="space-y-5 lg:sticky lg:top-6 lg:self-start">
        {accts.length > 1 && (
          <section className="card space-y-2">
            <div className="sect">Send to</div>
            <div className="space-y-1.5">
              {accts.map((a) => {
                const on = targets.includes(a.id);
                return (
                  <div key={a.id} className="flex items-center gap-2 text-[13px]">
                    <label className="flex flex-1 cursor-pointer items-center gap-2">
                      <input type="checkbox" className="accent-[#3794ff]" checked={on} onChange={() => togglePick(a.id)} />
                      <span className={on ? "text-bright" : "text-muted"}>{a.label}</span>
                      <span className={`h-1.5 w-1.5 rounded-full ${a.loggedIn ? "bg-up" : "bg-down"}`} title={a.loggedIn ? "Logged in" : "Not logged in"} />
                      {a.proxy.set && <span className="text-[10px] text-muted" title={a.proxy.status?.ip ? `Orders go out from ${a.proxy.status.ip}` : "Through a proxy"}>proxy</span>}
                    </label>
                    {on && multi && (
                      <label className="flex items-center gap-1 text-xs text-muted">
                        <input className="input num !h-[26px] !w-[52px] !px-1.5 text-center" inputMode="numeric" value={lotsFor(a.id)} onChange={(e) => setLotsBy((x) => ({ ...x, [a.id]: e.target.value }))} />lots
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted">{multi ? `One order goes to ${targets.length} account${targets.length > 1 ? "s" : ""} at the same moment, each through its own login and proxy. One failing does not stop the others.` : "Tick more accounts to send the same order to all of them."}</p>
          </section>
        )}
        <section className="card space-y-4">
          <div className="sect">This order</div>
          <p className={`text-[14px] leading-snug ${sel ? "text-bright" : "text-muted"}`}>{sentence}</p>
          <dl className="space-y-1.5 text-[13px]">
            <Line k="Type" v={`${KIND[OTYPES[d.otype]]}  ·  ${PRODUCT[pairs[Math.min(d.product, 1)][1]]}`} />
            <Line k="Quantity" v={units ? `${units} units` : "-"} />
            {pieces.length > 1 && <Line k="Will go out as" v={`${pieces.length} orders`} />}
            {pieces.length > 1 && <div className="text-right text-xs text-warn-ink">{pieces.join(" + ")}<br /><span className="text-muted">exchange limit {max} per order</span></div>}
            {slOn && <Line k="Stop loss" v={plan.trigger && plan.limit ? `${inr(plan.trigger)} / ${inr(plan.limit)}` : "-"} />}
            <Line k={d.otype === 0 ? "Approx. value" : "Order value"} v={value ? "Rs " + inr(value) : "-"} />
            <Line k="Margin needed" v={margin || "-"} action={<button className="link text-xs disabled:opacity-40" disabled={!loggedIn || !sel} onClick={checkMargin}>Check</button>} />
          </dl>
          <ErrorBox error={formErr} />
          {!loggedIn && <div className="rounded-[6px] bg-warn px-3 py-2 text-[13px] text-warn-ink">You are not logged in. <button className="underline" onClick={onLogin}>Log in</button> to send orders.</div>}
          <p className="text-xs text-muted">You always get a review box before anything goes to the exchange.</p>
          <button disabled={(multi ? false : !loggedIn) || !sel || busy || cool} onClick={submit}
            className={`h-[42px] w-full rounded-[8px] text-[14px] text-white transition duration-150 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 ${buy ? "bg-[#1f8a70] hover:bg-[#25a085]" : "bg-[#c0392b] hover:bg-[#d4473a]"}`}>
            {busy ? "Sending..." : cool ? "Sent" : `Review ${buy ? "buy" : "sell"} order${multi ? ` for ${targets.length} account${targets.length > 1 ? "s" : ""}` : ""}`}
          </button>
        </section>
        <section className="card">
          <div className="sect mb-2">Latest activity</div>
          {logs.length === 0 ? <div className="text-[13px] text-muted">Nothing yet.</div> :
            <ul className="space-y-1.5">{logs.slice(0, 6).map((l) => (
              <li key={l.id} className="flex gap-2 text-xs">
                <span className="num w-[56px] shrink-0 text-muted">{l.t}</span>
                <span className={l.level === "error" ? "text-down" : l.level === "ok" ? "text-up" : l.level === "warn" ? "text-warn-ink" : "text-ink2"}>{l.msg}</span>
              </li>))}</ul>}
        </section>
      </aside>

      {pending && (
        <ConfirmDialog title={`${pending.transactiontype === "BUY" ? "Buy" : "Sell"} ${pending.tradingsymbol}`} action={Array.isArray(pending._accounts) ? `Send to ${(pending._accounts as string[]).length} accounts` : `Send ${pieces.length > 1 ? pieces.length + " orders " : ""}to exchange`}
          onClose={() => setPending(null)} onYes={() => send(pending)}
          body={<>
            <div className={`mb-3 text-[15px] ${pending.transactiontype === "BUY" ? "text-up" : "text-down"}`}>{String(pending.transactiontype)} {String(pending.quantity)} units</div>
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

function Seg3({ value, onChange, items }: { value: number; onChange: (v: number) => void; items: { id: number; label: string }[] }) {
  return (
    <div className="flex h-[34px] gap-0.5 rounded-[7px] bg-bg p-0.5">
      {items.map((it) => (
        <button key={it.id} onClick={() => onChange(it.id)}
          className={`flex-1 rounded-[5px] px-2 text-[13px] transition-colors ${it.id === value ? "bg-[#3a3d41] text-bright" : "text-muted hover:bg-panel2 hover:text-text"}`}>{it.label}</button>
      ))}
    </div>
  );
}

function Line({ k, v, action }: { k: string; v: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted">{k}</dt>
      <dd className="num flex items-center gap-2 text-text">{v}{action}</dd>
    </div>
  );
}
