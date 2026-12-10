// Limits you set on yourself, checked before an order leaves the ticket or the basket: the most lots in one order,
// and no new orders once the day's loss limit has been reached. Exit, stop loss and cancel are never blocked.
// They guard this browser only; the Angel One app is not affected.
import { useSyncExternalStore } from "react";
import { getAccount } from "./api";
import { getDay } from "./day";

export type Guards = { maxLots: number | null; lock: boolean };
const KEY = `ex-guards-${getAccount()}${import.meta.env.DEV && location.search.includes("demo") ? "-demo" : ""}`;
const load = (): Guards => {
  try { return { maxLots: null, lock: false, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return { maxLots: null, lock: false }; }
};
let state = load();
const subs = new Set<() => void>();
window.addEventListener("storage", (e) => { if (e.key === KEY) { state = load(); subs.forEach((f) => f()); } });

export const useGuards = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
export const setGuards = (p: Partial<Guards>) => { state = { ...state, ...p }; localStorage.setItem(KEY, JSON.stringify(state)); subs.forEach((f) => f()); };

/** Why an order of this many lots may not be sent, or null when it may. */
export function blocked(lots: number): string | null {
  if (state.lock && getDay().lossFired) return "Your day loss limit has been reached and you asked for new orders to stop. Exit and Cancel still work. To lift it, change the loss limit under the MTM figure.";
  if (state.maxLots && lots > state.maxLots) return `This is ${lots} lots. You limited one order to ${state.maxLots}. Change the limit under the MTM figure if you mean it.`;
  return null;
}
