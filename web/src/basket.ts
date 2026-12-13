// A basket: several orders put together on the ticket and sent together to the account on screen.
// Buys go first, so a sold option is covered by the one bought. If a buy does not go through, no sell is sent.
import { fromStore } from "./ext";
import { api, asError, getAccount } from "./api";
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
export const MOST_LEGS = 24;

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

export const useBasket = () => fromStore((f) => { subs.add(f); return () => subs.delete(f); }, () => list);
export const addLeg = (l: Omit<Leg, "id" | "day">) => {
  if (list.length < MOST_LEGS) set([...list, { ...l, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, day: dayOf(Date.now()) }]);
};
export const removeLeg = (id: string) => set(list.filter((l) => l.id !== id));
export const clearBasket = () => set([]);

export const inSendOrder = (legs: Leg[]) => [...legs].sort((a, b) => Number(a.side === "SELL") - Number(b.side === "SELL"));

export type Step = { state: "waiting" | "sending" | "sent" | "failed" | "unsure" | "held"; text?: string };

/**
 * Sends the basket in one request. The server checks every order and the margin for all of them before anything
 * goes, then sends the buys together and the sells the moment the buys fill. `say` is told how each leg went.
 * Returns how many went.
 */
export async function sendBasket(legs: Leg[], say: (id: string, s: Step) => void): Promise<number> {
  const queue = inSendOrder(legs);
  queue.forEach((l) => say(l.id, { state: "sending" }));
  try {
    const r = await api.sendBasket(queue.map((l) => l.order));
    const unsure = new Set<string>();
    queue.forEach((l, i) => {
      const step = r.legs[i];
      say(l.id, step);
      if (step.state === "sent") removeLeg(l.id);
      if (step.state === "unsure") unsure.add(l.id);
    });
    if (unsure.size) set(list.map((x) => (unsure.has(x.id) ? { ...x, unsure: true } : x)));
    return r.sent;
  } catch (e) {
    const x = asError(e);
    // only a lost connection to Executor itself leaves it unknown: every refusal it gives means nothing was sent
    if (["OFFLINE", "BAD_REPLY", "UNKNOWN"].includes(x.code)) {
      queue.forEach((l) => say(l.id, { state: "unsure", text: `${x.title}. ${x.message}` }));
      set(list.map((l) => (queue.some((q) => q.id === l.id) ? { ...l, unsure: true } : l)));
    } else {
      say(queue[0].id, { state: "failed", text: `${x.title}. ${x.message}` });
      queue.slice(1).forEach((l) => say(l.id, { state: "held", text: "Nothing was sent" }));
    }
    return 0;
  }
}

/**
 * Sends the same basket to several accounts. Each account checks its own margin and goes on its own. Once anything
 * may have gone anywhere the basket is emptied: sending it again would double it in the accounts that have it.
 */
export async function sendToAccounts(legs: Leg[], accounts: string[]) {
  const queue = inSendOrder(legs);
  const empty = () => set(list.filter((l) => !queue.some((q) => q.id === l.id)));
  try {
    const r = await api.sendBasketAll(accounts, queue.map((l) => l.order));
    if (r.results.some((x) => x.error?.code === "UNKNOWN" || x.data?.legs.some((s) => s.state === "sent" || s.state === "unsure"))) empty();
    return r.results;
  } catch (e) {
    if (["OFFLINE", "BAD_REPLY"].includes(asError(e).code)) set(list.map((l) => (queue.some((q) => q.id === l.id) ? { ...l, unsure: true } : l)));
    throw e;
  }
}
