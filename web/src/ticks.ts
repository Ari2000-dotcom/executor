// Live prices from the server's market data feed. Held outside React state so a tick only re-renders what shows it.
import { useSyncExternalStore } from "react";

const prices = new Map<string, number>();
let version = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const tickKey = (ex: string, token: string) => `${ex}|${token}`;

export function pushTicks(batch: [string, string, number][]) {
  let changed = false;
  for (const [e, t, p] of batch) {
    if (prices.get(tickKey(e, t)) !== p) { prices.set(tickKey(e, t), p); changed = true; }
  }
  if (changed) { version++; subs.forEach((f) => f()); }
}

export const useTickVersion = () => useSyncExternalStore(subscribe, () => version);
export function useLtp(ex?: string, token?: string): number | undefined {
  return useSyncExternalStore(subscribe, () => (ex && token ? prices.get(tickKey(ex, token)) : undefined));
}
export const getLtp = (ex: string, token: string) => prices.get(tickKey(ex, token));
