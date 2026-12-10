// Live prices from the server's market data feed. Held outside React state so a tick only re-renders what shows it.
import { startTransition, useEffect, useState, useSyncExternalStore } from "react";
import { useShown } from "./screen";

const prices = new Map<string, number>();
let version = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** for what must react to prices without being on the screen, such as price alerts */
export const subscribeTicks = subscribe;

export const tickKey = (ex: string, token: string) => `${ex}|${token}`;

export function pushTicks(batch: [string, string, number][]) {
  let changed = false;
  for (const [e, t, p] of batch) {
    if (prices.get(tickKey(e, t)) !== p) { prices.set(tickKey(e, t), p); changed = true; }
  }
  if (changed) { version++; subs.forEach((f) => f()); }
}

// Totals are worked out from every price and redraw whole panels, so they follow at most four times a second.
const slow = new Set<() => void>();
let waiting: ReturnType<typeof setTimeout> | undefined;
let slowVersion = 0;
subs.add(() => {
  waiting ??= setTimeout(() => { waiting = undefined; slowVersion = version; slow.forEach((f) => f()); }, 250);
});
const subscribeSlow = (f: () => void) => { slow.add(f); return () => { slow.delete(f); }; };
// As a transition, so a click never waits for a panel that is busy redrawing its totals.
export function useTickVersion() {
  const shown = useShown();
  const [v, setV] = useState(slowVersion);
  useEffect(() => {
    if (!shown) return;
    setV(slowVersion);
    return subscribeSlow(() => startTransition(() => setV(slowVersion)));
  }, [shown]);
  return v;
}
export function useLtp(ex?: string, token?: string): number | undefined {
  return useSyncExternalStore(subscribe, () => (ex && token ? prices.get(tickKey(ex, token)) : undefined));
}
export const getLtp = (ex: string, token: string) => prices.get(tickKey(ex, token));
