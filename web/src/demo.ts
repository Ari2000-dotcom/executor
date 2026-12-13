// Development only (npm run dev, open /?demo). Fake data to check the screens. Never part of the built package.
import type { Book, Instr, Order, Position, Issue } from "./api";
import { pushTicks } from "./ticks";

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

const UND = [
  { n: "NIFTY", lot: 65, max: 1755, base: 25800, step: 50, ex: "NFO" },
  { n: "BANKNIFTY", lot: 30, max: 900, base: 58000, step: 100, ex: "NFO" },
  { n: "SENSEX", lot: 20, max: 1000, base: 84000, step: 100, ex: "BFO" },
];
const EXP = ["08DEC2026", "15DEC2026", "29DEC2026"];
const sym = (u: (typeof UND)[0], e: string, k: number, o: string) => `${u.n}${e.slice(0, 5)}${e.slice(7)}${k}${o}`;

const orders: Order[] = [];
const statuses = ["complete", "complete", "complete", "open", "trigger pending", "rejected", "cancelled"];
for (let i = 0; i < 34; i++) {
  const u = pick(UND), e = pick(EXP), o = pick(["CE", "PE"]) as "CE" | "PE", k = u.base + (Math.floor(rnd() * 9) - 4) * u.step;
  const st = statuses[i % statuses.length];
  const isSl = st === "trigger pending";
  const qty = u.lot * (1 + Math.floor(rnd() * 4));
  const t = 9 * 3600 + 15 * 60 + i * 640;
  orders.push({
    orderid: String(1207000000000 + i), variety: "NORMAL", ordertype: isSl ? "STOPLOSS_MARKET" : pick(["MARKET", "LIMIT", "LIMIT"]),
    producttype: pick(["INTRADAY", "CARRYFORWARD"]), duration: "DAY", price: isSl ? "0" : (80 + rnd() * 120).toFixed(2), triggerprice: isSl ? (60 + rnd() * 50).toFixed(2) : "0",
    quantity: String(qty), filledshares: st === "complete" ? String(qty) : "0", tradingsymbol: sym(u, e, k, o), transactiontype: isSl ? "SELL" : (i % 3 ? "BUY" : "SELL"),
    exchange: u.ex, symboltoken: String(40000 + i), averageprice: st === "complete" ? (90 + rnd() * 80).toFixed(2) : "0",
    updatetime: `07-Dec-2026 ${String(Math.floor(t / 3600)).padStart(2, "0")}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`,
    _open: st === "open" || st === "trigger pending", _status: st,
    _note: st === "rejected" ? "Not enough funds. Check Funds. Reduce the quantity or add funds." : st === "cancelled" ? "" : "",
    _under: u.n, _expiry: e, _strike: k, _opt: o, _lot: u.lot, _max: u.max,
  });
}
// two filled legs that match open positions, so the Manage dialog can be tried: a sold PE (short 65) and a bought CE (long 130)
const leg = (id: string, o: "CE" | "PE", side: "BUY" | "SELL", qty: number, avg: string): Order => ({
  orderid: id, variety: "NORMAL", ordertype: "MARKET", producttype: "INTRADAY", duration: "DAY", price: "0", triggerprice: "0", quantity: String(qty),
  filledshares: String(qty), tradingsymbol: sym(UND[0], "08DEC2026", 25800, o), transactiontype: side, exchange: "NFO", symboltoken: "25800" + o, averageprice: avg,
  updatetime: "07-Dec-2026 15:28:" + (o === "PE" ? "10" : "04"), _open: false, _status: "complete", _note: "", _under: "NIFTY", _expiry: "08DEC2026", _strike: 25800, _opt: o,
  _lot: 65, _max: 1755, _token: "25800" + o,
});
orders.push(leg("1207900000003", "PE", "BUY", 65, "80.00"), leg("1207900000002", "PE", "SELL", 65, "98.10"), leg("1207900000001", "CE", "BUY", 130, "112.40"));
orders.reverse();

const mkPos = (u: (typeof UND)[0], e: string, k: number, o: "CE" | "PE", net: number, avg: number, ltp: number, sl: number, prod = "INTRADAY"): Position => ({
  key: `${u.ex}|${k}${o}|${prod}`, exchange: u.ex, symbol: sym(u, e, k, o), token: String(k) + o, product: prod, net, avg, ltp,
  pnl: net !== 0 ? net * (ltp - avg) : 1200 + rnd() * 3000 - 1500, open: net !== 0, buyqty: net > 0 || !net ? Math.abs(net) || u.lot * 2 : 0, sellqty: net < 0 ? Math.abs(net) : !net ? u.lot * 2 : 0, sl_qty: sl,
  base: net !== 0 ? -net * avg : 1200 + rnd() * 3000 - 1500, buyavg: net >= 0 ? avg || 101.5 : 0, sellavg: net <= 0 ? avg || 118.25 : 0,
  cfqty: prod === "CARRYFORWARD" ? net : 0,
  _under: u.n, _expiry: e, _strike: k, _opt: o, _lot: u.lot, _max: u.max,
});
const N = UND[0], B = UND[1], S = UND[2];
const positions: Position[] = [
  mkPos(N, EXP[0], 25800, "CE", 130, 112.4, 131.2, 130),
  mkPos(N, EXP[0], 25800, "PE", -65, 98.1, 71.3, 0),
  mkPos(N, EXP[1], 25900, "CE", 65, 140.0, 118.5, 130),
  mkPos(B, EXP[0], 58000, "CE", 60, 210.3, 240.9, 30, "CARRYFORWARD"),
  mkPos(B, EXP[0], 57800, "PE", -30, 180.0, 150.2, 30),
  mkPos(S, EXP[0], 84000, "CE", 40, 95.0, 90.1, 40),
  mkPos(S, EXP[1], 83800, "PE", 20, 120.0, 132.0, 0),
  mkPos(N, EXP[0], 25700, "CE", 0, 0, 0, 0),
  mkPos(B, EXP[1], 58200, "PE", 0, 0, 0, 0),
];
const issues: Issue[] = [
  { level: "danger", symbol: positions[4].symbol, title: "A stop loss is on the wrong side", detail: "You are short 30 units, but there is a SELL stop loss for 30 units. When it triggers it will ADD to your position instead of closing it." },
  { level: "danger", symbol: positions[2].symbol, title: "Stop loss is bigger than the position", detail: "Position 65 units, stop loss 130 units. When it triggers, the extra 65 units will open a NEW short position." },
  { level: "warn", symbol: positions[1].symbol, title: "No stop loss", detail: "65 units are open and nothing is protecting them." },
  { level: "warn", symbol: positions[6].symbol, title: "No stop loss", detail: "20 units are open and nothing is protecting them." },
  { level: "info", symbol: "NIFTY", title: "6 orders were rejected today", detail: "Latest: Not enough funds. Check Funds. Reduce the quantity or add funds." },
];
// /?demo&big : very large quantities and sums, to check that nothing runs out of its column
if (location.search.includes("big") || location.search.includes("huge")) {
  const times = location.search.includes("huge") ? 130000 : 1800;
  for (const o of orders) { o.quantity = String(+o.quantity * times); o.filledshares = String(+o.filledshares * times); }
  for (const p of positions) { p.net *= times; p.sl_qty *= times; p.base *= times; p.pnl *= times; }
}
const book: Book = { orders, positions, total: positions.reduce((s, p) => s + p.pnl, 0), issues, danger: 2, warn: 2 };

const ok = <T,>(v: T) => Promise.resolve(v);
let placed = 0;

const index: [string, string, number][] = [["NSE", "99926000", 25818.4], ["NSE", "99926009", 57940.2], ["BSE", "99919000", 84012.7]];
// fake live prices: every open position moves a little twice a second
const last = new Map(positions.filter((p) => p.open).map((p) => [p, p.ltp]));
const orderPx = new Map(orders.filter((o) => o._open).map((o) => [o, Math.max(5, +o.price || 90)]));
setInterval(() => {
  const batch: [string, string, number][] = [];
  orderPx.forEach((v, o) => { const n = Math.max(1, v + (rnd() - 0.5) * 1.4); orderPx.set(o, n); batch.push([o.exchange, o._token ?? o.symboltoken ?? "", +n.toFixed(2)]); });
  last.forEach((v, p) => { const n = Math.max(1, v + (rnd() - 0.48) * 1.2); last.set(p, n); batch.push([p.exchange, p.token, +n.toFixed(2)]); });
  index.forEach((i) => { i[2] = +(i[2] + (rnd() - 0.5) * 6).toFixed(2); batch.push([i[0], i[1], i[2]]); });
  pushTicks(batch);
}, 500);
// the other demo accounts hold some of the same contracts in other sizes
const OTHERS: Record<string, { times: number; legs: number[] }> = { rahul: { times: 2, legs: [0, 1, 3, 7] }, priya: { times: 1, legs: [2, 4, 5] }, family: { times: 3, legs: [0, 5, 6] } };
const desks = new Map<string, Book>();
function desk(id: string): Book {
  const o = OTHERS[id];
  if (!o) return book;
  let d = desks.get(id);
  if (!d) {
    const held = o.legs.map((i) => structuredClone(positions[i])).map((p) => ({ ...p, net: p.net * o.times, sl_qty: p.sl_qty * o.times, base: p.base * o.times, pnl: p.pnl * o.times }));
    const mine = orders.filter((_, i) => i % (o.legs.length + 3) === o.times % 3).map((x) => structuredClone(x));
    d = { orders: mine, positions: held, total: held.reduce((s, p) => s + p.pnl, 0), issues: issues.filter((x) => held.some((p) => p.symbol === x.symbol)), danger: 0, warn: held.filter((p) => p.open && !p.sl_qty).length };
    desks.set(id, d);
  }
  return d;
}

export function demoCall(path: string, body?: unknown, account = "main"): Promise<unknown> {
  // what is changed below changes only that account's book
  const { orders, positions } = desk(account);
  if (location.search.includes("fail") && account === "priya" && /exit|cancel/.test(path))
    return Promise.reject({ code: "AB1004", title: "Angel One did not answer", message: "The order may or may not have gone.", hint: "Check the account.", broker: "" });
  const proxy = { set: false, address: "", user: "", hasPass: false, ip: "", base: "", all: false, status: null };
  if (path.startsWith("/api/accounts") && location.search.includes("many")) return ok(Array.from({ length: 200 }, (_, i) => ({
    id: i ? `a${i}` : "main", label: i ? `Client ${String(i).padStart(3, "0")}` : "Main account", client: `D${1000 + i}`, apiKey: "••••", hasPin: true, totpAuto: true,
    main: !i, loggedIn: i % 23 !== 5, since: "09:01", wsConnected: true, proxy })));
  if (path.startsWith("/api/accounts")) return ok([
    { id: "main", label: "Main account", client: "DEMO", apiKey: "••••", hasPin: true, totpAuto: true, main: true, loggedIn: true, since: "09:01", wsConnected: true, proxy },
    ...[["rahul", "Rahul", "R1042"], ["priya", "Priya", "P2231"], ["family", "Family HUF", "F0087"]].map(([id, label, client]) => ({ id, label, client, apiKey: "••••", hasPin: true, totpAuto: true, main: false, loggedIn: true, since: "09:02", wsConnected: true, proxy })),
    { id: "second", label: "Second account", client: "DEMO2", apiKey: "••••", hasPin: true, totpAuto: false, main: false, loggedIn: false, since: null, wsConnected: false, proxy },
  ]);
  if (path.startsWith("/api/trades")) return ok(orders.filter((o) => o._status === "complete").slice(0, 12).map((o) => ({ filltime: o.updatetime?.split(" ")[1], tradingsymbol: o.tradingsymbol, transactiontype: o.transactiontype, producttype: o.producttype, fillsize: o.quantity, fillprice: o.averageprice, tradevalue: String(+o.quantity * +(o.averageprice ?? 0)) })));
  if (path.startsWith("/api/holdings")) return ok({ holdings: [{ tradingsymbol: "SBIN-EQ", quantity: "40", averageprice: "712.40", ltp: "801.15", profitandloss: "3550", pnlpercentage: "12.46" }], totalholding: { totalholdingvalue: "32046", totalinvvalue: "28496", totalprofitandloss: "3550", totalpnlpercentage: "12.46" } });
  if (path === "/api/gtt") return ok([{ id: 1, exchange: "NSE", tradingsymbol: "SBIN-EQ", symboltoken: "3045", transactiontype: "SELL", producttype: "DELIVERY", qty: "40", triggerprice: "850", price: "848", stoplosstriggerprice: "760", stoplossprice: "758", gttType: "OCO", status: "NEW", _under: "SBIN-EQ", _opt: "EQ" }]);
  if (path.startsWith("/api/session")) return ok({ loggedIn: true, client: "DEMO", since: "", wsConnected: true, feedConnected: true, saved: { apiKey: "", client: "", pin: false, totpAuto: false }, publicIp: "203.0.113.7", localIp: "10.0.0.2", scrips: 122779, scripNote: "" });
  if (path.startsWith("/api/book")) return ok(structuredClone(desk(account)));
  const drop = (o: Order) => { o._open = false; o._status = "cancelled"; };
  if (path === "/api/order/cancel_all") {
    const waiting = orders.filter((o) => o._open);
    waiting.forEach(drop);
    return new Promise((r) => setTimeout(() => r({ results: waiting.map((o) => ({ ok: true, orderid: String(o.orderid) })) }), 900));
  }
  if (path === "/api/order/cancel") {
    const id = (body as { orderid: string }).orderid;
    return new Promise((r) => setTimeout(() => { orders.filter((o) => String(o.orderid) === id).forEach(drop); r({}); }, 900));
  }
  if (path.startsWith("/api/exit")) return new Promise((done) => setTimeout(() => {
    const key = (body as { key?: string }).key;
    const closing = positions.filter((p) => p.open && (!key || p.key === key));
    closing.forEach((p) => { p.pnl = p.base + p.net * p.ltp; p.base = p.pnl; p.open = false; p.net = 0; p.sl_qty = 0; });
    done({ results: closing.map(() => ({ ok: true })) });
  }, 1200));
  if (path.startsWith("/api/market_rule")) return ok(body ?? { on: true, bidask: true, adjust: "0.5%", times: 12, every_seconds: 3, force_last: true, max_chase: "0" });
  if (path.startsWith("/api/screener")) {
    return ok([["main", "Main account"], ["rahul", "Rahul"], ["priya", "Priya"], ["family", "Family HUF"]].map(([id, label]) => {
      const d = desk(id);
      return { account: id, label, loggedIn: true, age: 2, error: null, positions: structuredClone(d.positions.filter((p) => p.open)), issues: d.issues.map((i) => ({ ...i, confirmed: true })) };
    }));
  }
  if (path.startsWith("/api/squareoff")) {
    // /?demo shows open positions after 3:25 PM, /?demo&flat shows the all-zero state
    const open = location.search.includes("flat") ? [] : positions.filter((p) => p.open).map((p) => ({ account: "main", label: "Main", exchange: p.exchange, symbol: p.symbol, product: p.product, net: p.net }));
    return ok({ due: true, checked: 1, open, unchecked: [] });
  }
  if (path.startsWith("/api/funds")) return ok({ cash: 184230.5, used: 96420.25, net: 280650.75, m2m: book.total, raw: {} });
  if (path.startsWith("/api/search")) {
    const q = decodeURIComponent(path.split("q=")[1] ?? "").toLowerCase();
    const out: Instr[] = [];
    for (const u of UND) for (const e of EXP) for (const o of ["CE", "PE"]) {
      const k = u.base;
      const s = sym(u, e, k, o);
      if (q.split(" ").every((w) => s.toLowerCase().includes(w) || u.n.toLowerCase().includes(w))) out.push({ token: s, symbol: s, name: u.n, exchange: u.ex, expiry: e, strike: k, lot: u.lot, tick: 0.05, kind: "OPTIDX", freeze: u.max + u.lot, max_qty: u.max });
    }
    // contracts held in the demo answer with the same token as their position, as the real scrip list does
    for (const p of positions) {
      const u = UND.find((x) => p.symbol.startsWith(x.n))!;
      if (!q.split(" ").every((w) => p.symbol.toLowerCase().includes(w))) continue;
      const at = out.findIndex((i) => i.symbol === p.symbol);
      if (at >= 0) out.splice(at, 1);
      out.unshift({ token: p.token, symbol: p.symbol, name: u.n, exchange: p.exchange, expiry: p._expiry ?? "", strike: p._strike ?? 0, lot: u.lot, tick: 0.05, kind: "OPTIDX", freeze: u.max + u.lot, max_qty: u.max });
    }
    return ok(out.slice(0, 20));
  }
  if (path.startsWith("/api/chain")) {
    const q = new URLSearchParams(path.split("?")[1]);
    const u = UND.find((x) => x.n === q.get("under"));
    if (!u) return ok({ names: UND.map((x) => x.n), expiries: [], expiry: "", items: [] });
    const expiry = EXP.includes(q.get("expiry") ?? "") ? q.get("expiry")! : EXP[0];
    const items: Instr[] = [];
    const ticks: [string, string, number][] = [];
    for (let i = -15; i <= 15; i++) for (const o of ["CE", "PE"]) {
      const k = u.base + i * u.step;
      items.push({ token: k + o, symbol: sym(u, expiry, k, o), name: u.n, exchange: u.ex, expiry, strike: k, lot: u.lot, tick: 0.05, kind: "OPTIDX", freeze: u.max + u.lot, max_qty: u.max });
      const spot = index[UND.indexOf(u)][2], intrinsic = Math.max(0, o === "CE" ? spot - k : k - spot);
      if (!positions.some((p) => p.open && p.token === k + o)) ticks.push([u.ex, k + o, +(intrinsic + Math.max(1, 90 * Math.exp(-Math.abs(k - spot) / (u.step * 5)))).toFixed(2)]);
    }
    setTimeout(() => pushTicks(ticks), 50);
    return ok({ names: UND.map((x) => x.n), expiries: EXP, expiry, items });
  }
  if (path.startsWith("/api/feed/watch")) return ok({ watching: 1 });
  if (path.startsWith("/api/stoploss")) return ok({ orders: [{ orderid: "S1", qty: 65 }], error: null, unsent: 0 });
  if (path.startsWith("/api/ltp")) return ok({ ltp: (120 + rnd() * 3).toFixed(2) });
  if (path.startsWith("/api/order/check")) return ok({ valid: true });
  if (path.startsWith("/api/multi/basket")) {
    const b = body as { accounts: string[]; orders: unknown[] };
    const sending = !path.startsWith("/api/multi/basket_check");
    return ok({ results: b.accounts.map((id) => ({ account: id, label: id, ok: true, data: sending
      ? { legs: b.orders.map((_, i) => ({ state: "sent", text: `Order ${id}-${i + 1}` })), sent: b.orders.length, ms: 900 }
      : { required: 84210.4, available: 250000 } })) });
  }
  if (path.startsWith("/api/basket/check")) return ok({ required: 84210.4, available: 250000 });
  if (path.startsWith("/api/basket/send")) {
    const n = (body as { orders: unknown[] }).orders.length;
    return ok({ legs: Array.from({ length: n }, (_, i) => ({ state: "sent", text: `Order B${i + 1}` })), sent: n, ms: 420 });
  }
  if (path.startsWith("/api/margin")) return ok({ required: 84210.4 });
  if (path.startsWith("/api/order/place")) {
    const b = body as { quantity: number; sl?: unknown };
    if (location.search.includes("fail") && (body as { transactiontype?: string }).transactiontype === "SELL")
      return Promise.reject({ code: "AB1004", title: "Angel One had a temporary problem", message: "The order may or may not have gone.", hint: "Check the Orders page first.", broker: "" });
    const max = 1755, n = Math.ceil(b.quantity / max);
    const made = Array.from({ length: n }, (_, i) => ({ orderid: `D${Date.now()}${placed++}`, qty: Math.min(max, b.quantity - i * max), ms: 38 + i * 6 }));
    const f = body as unknown as Order, market = f.ordertype === "MARKET";
    for (const m of made) orders.unshift({ ...orders[0], ...f, orderid: m.orderid, quantity: m.qty, filledshares: market ? m.qty : 0, averageprice: market ? 100 : 0,
      _open: !market, _status: market ? "complete" : "open", _note: "", updatetime: new Date().toLocaleTimeString("en-GB") });
    return ok({ orders: made, total_ms: 42 + n * 40, sliced: n > 1, max_per_order: max, error: null, unsent: 0, sl_armed: !!b.sl });
  }
  return ok({});
}

/** Sample notification lines for ?demo. The first one also pops up. */
export const demoNotices = () => ([
  { ago: 0, level: "error", cat: "order", title: "Order rejected: Not enough funds", message: "BUY 40 SENSEX15DEC2684200PE was rejected.", hint: "Check Funds. Reduce the quantity or add funds.", broker: "Insufficient Funds", account: "Main account", facts: { side: "BUY", symbol: "SENSEX15DEC2684200PE", qty: "40", filled: "0", price: "107.62", kind: "LIMIT", product: "INTRADAY", orderid: "251211000000412" } },
  { ago: 95, level: "ok", cat: "order", title: "Order complete: SELL 65 NIFTY08DEC2625800PE at 98.10", account: "Main account", facts: { side: "SELL", symbol: "NIFTY08DEC2625800PE", qty: "65", filled: "65", avg: "98.10", kind: "MARKET", product: "INTRADAY", orderid: "251211000000398" } },
  { ago: 420, level: "warn", cat: "system", title: "Order proxy problem", message: "The proxy did not answer.", hint: "Orders may fail. Use the Angel One app until this is fixed.", account: "Main account" },
  { ago: 1900, level: "info", cat: "order", title: "Order placed: BUY 60 SENSEX29DEC2684100PE limit 139.64", account: "Rahul", facts: { side: "BUY", symbol: "SENSEX29DEC2684100PE", qty: "60", filled: "0", price: "139.64", kind: "LIMIT", product: "INTRADAY", orderid: "251211000000377" } },
  { ago: 5400, level: "ok", cat: "system", title: "Logged in to Angel One.", account: "Main account" },
  { ago: 90000, level: "error", cat: "risk", title: "NIFTY08DEC2625800CE still open after 3:25 PM", account: "Main account", facts: { net: "+130", symbol: "NIFTY08DEC2625800CE", product: "INTRADAY" } },
] as const).map((n) => ({ ...n }));
