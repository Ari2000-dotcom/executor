// Price alerts: a bell when a contract reaches a price. They place no order, and they can only ring while this page
// is open, because it is this page that watches the live prices.
import { brokerSuffix } from "./api";
import { fromStore } from "./ext";
import { getLtp, subscribeTicks } from "./ticks";
import { want } from "./watch";

export type PriceAlert = { id: string; exchange: string; token: string; symbol: string; dir: "above" | "below"; price: number; made: number };
export const MOST = 20;

const KEY = (import.meta.env.DEV && location.search.includes("demo") ? "ex-alerts-demo" : "ex-alerts") + brokerSuffix;
const load = (): PriceAlert[] => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.filter((a) => a && typeof a.price === "number" && a.token) : [];
  } catch { return []; }
};
let list = load();
const subs = new Set<() => void>();
const set = (next: PriceAlert[]) => {
  list = next;
  localStorage.setItem(KEY, JSON.stringify(list));
  want("alerts", list);
  subs.forEach((f) => f());
};
want("alerts", list);
// added or removed in another browser tab
window.addEventListener("storage", (e) => { if (e.key === KEY) { list = load(); want("alerts", list); subs.forEach((f) => f()); } });

export const useAlerts = () => fromStore((f) => { subs.add(f); return () => subs.delete(f); }, () => list);
export const addAlert = (a: Omit<PriceAlert, "id" | "made">) => {
  if (list.length < MOST) set([{ ...a, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, made: Date.now() }, ...list]);
};
export const removeAlert = (id: string) => set(list.filter((a) => a.id !== id));

type Ring = (a: PriceAlert, last: number) => void;
/** Calls `ring` once for each alert whose price has been reached, and removes it. */
export function listen(ring: Ring) {
  return subscribeTicks(() => {
    const hit: [PriceAlert, number][] = [];
    for (const a of list) {
      const p = getLtp(a.exchange, a.token);
      if (p && (a.dir === "above" ? p >= a.price : p <= a.price)) hit.push([a, p]);
    }
    if (!hit.length) return;
    set(list.filter((a) => !hit.some(([h]) => h.id === a.id)));
    for (const [a, p] of hit) ring(a, p);
  });
}
