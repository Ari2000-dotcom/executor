// A basket: several orders put together on the ticket and sent one after another to the account on screen.
// Buys go first, so a sold option is covered by the one bought. It stops at the first order that does not go through.
import { useSyncExternalStore } from "react";
import { api, asError, getAccount, type PlaceResult } from "./api";
import { dayOf } from "./notify";

export type Leg = {
  id: string; day: string; symbol: string; side: "BUY" | "SELL"; qty: number; lot: number; strike: number; exchange: string; token: string;
  /** 0 when it goes at market */
  price: number;
  /** exactly what the ticket would have sent */
  order: Record<string, unknown>;
  /** the broker may or may not have taken it: never sent again without being removed and added again */
  unsure?: boolean;
};
export const MOST_LEGS = 10;

const KEY = `ex-basket-${getAccount()}${import.meta.env.DEV && location.search.includes("demo") ? "-demo" : ""}`;
const load = (): Leg[] => {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) || "[]");
    // yesterday's basket is not today's: prices and expiries have moved on
    return Array.isArray(l) ? l.filter((x) => x?.order && x.day === dayOf(Date.now())) : [];
  } catch { return []; }
};
let list = load();
const subs = new Set<() => void>();
const set = (next: Leg[]) => { list = next; localStorage.setItem(KEY, JSON.stringify(list)); subs.forEach((f) => f()); };
window.addEventListener("storage", (e) => { if (e.key === KEY) { list = load(); subs.forEach((f) => f()); } });

export const useBasket = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => list);
export const addLeg = (l: Omit<Leg, "id" | "day">) => {
  if (list.length < MOST_LEGS) set([...list, { ...l, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, day: dayOf(Date.now()) }]);
};
export const removeLeg = (id: string) => set(list.filter((l) => l.id !== id));
export const clearBasket = () => set([]);

export const inSendOrder = (legs: Leg[]) => [...legs].sort((a, b) => Number(a.side === "SELL") - Number(b.side === "SELL"));

export type Step = { state: "waiting" | "sending" | "sent" | "failed" | "unsure" | "held"; text?: string };

export const FILL_WAIT = 20_000;

/** Watches the order book until every one of these orders has filled. An answer of "no" holds the sells. */
async function filled(ids: string[], wait = FILL_WAIT): Promise<"yes" | "refused" | "waiting"> {
  const end = Date.now() + wait;
  while (Date.now() < end) {
    try {
      const orders = (await api.book()).orders;
      const status = ids.map((id) => orders.find((o) => String(o.orderid) === id)?._status ?? "");
      if (status.some((s) => /rejected|cancel/i.test(s))) return "refused";
      if (status.every((s) => /complete/i.test(s))) return "yes";
    } catch { /* the book could not be read this time: ask again until the time is up */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return "waiting";
}

/** Sends the legs. `say` is told how each one is going. Returns how many went. */
export async function sendBasket(legs: Leg[], say: (id: string, s: Step) => void): Promise<number> {
  const queue = inSendOrder(legs);
  // every order is checked before the first one leaves
  for (const l of queue) {
    try { await api.check(l.order); } catch (e) {
      say(l.id, { state: "failed", text: asError(e).message });
      queue.filter((x) => x.id !== l.id).forEach((x) => say(x.id, { state: "held", text: "Nothing was sent" }));
      return 0;
    }
  }
  let sent = 0;
  const bought: { leg: Leg; ids: string[] }[] = [];
  let covered = false;
  for (let i = 0; i < queue.length; i++) {
    const l = queue[i];
    // before the first sell, every buy must really have filled, or the sold option would stand uncovered
    if (l.side === "SELL" && bought.length && !covered) {
      queue.slice(i).forEach((x) => say(x.id, { state: "waiting", text: "Waiting for the buys to fill..." }));
      const got = await filled(bought.flatMap((b) => b.ids));
      if (got !== "yes") {
        const why = got === "refused" ? "Not sent: a buy was rejected or cancelled" : `Not sent: a buy had not filled after ${FILL_WAIT / 1000} seconds. Check the Orders page`;
        queue.slice(i).forEach((x) => say(x.id, { state: "held", text: why }));
        break;
      }
      covered = true;
      bought.forEach((b) => say(b.leg.id, { state: "sent", text: `Filled. Order ${b.ids.join(", ")}` }));
    }
    say(l.id, { state: "sending" });
    let problem: Step | null = null;
    try {
      const r: PlaceResult = await api.place(l.order);
      if (r.error) {
        problem = { state: "unsure", text: `${r.orders.length} part(s) confirmed, ${r.unsent} units ${r.unsure ? "may or may not have gone" : "were not sent"}. ${r.error.message}` };
      } else {
        say(l.id, { state: "sent", text: `Order ${r.orders.map((o) => o.orderid).join(", ")}` });
        removeLeg(l.id);
        sent++;
        if (l.side === "BUY") bought.push({ leg: l, ids: r.orders.map((o) => String(o.orderid)) });
      }
    } catch (e) {
      const x = asError(e);
      // the same codes the server treats as "may have gone": no good answer says nothing about whether it arrived
      const refused = !["TIMEOUT", "NETWORK", "BAD_REPLY", "BROKER_DOWN", "AB1004", "AB2001", "OFFLINE", "UNKNOWN"].includes(x.code);
      problem = { state: refused ? "failed" : "unsure", text: `${x.title}. ${x.message}` };
    }
    if (problem) {
      say(l.id, problem);
      if (problem.state === "unsure") set(list.map((x) => (x.id === l.id ? { ...x, unsure: true } : x)));
      queue.slice(i + 1).forEach((x) => say(x.id, { state: "held", text: "Not sent, because the order before it did not go through" }));
      break;
    }
  }
  return sent;
}
