// Live prices from the server's market data feed. Each contract has a signal of its own, so a tick redraws only
// the figure that shows it.
import { createEffect, createMemo, createSignal, type Accessor, type Setter } from "solid-js";
import { useShown } from "./screen";

const prices = new Map<string, number>();
const signals = new Map<string, [Accessor<number | undefined>, Setter<number | undefined>]>();
let version = 0;
const subs = new Set<() => void>();
/** for what must react to prices without being on the screen, such as price alerts */
export const subscribeTicks = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const tickKey = (ex: string, token: string) => `${ex}|${token}`;

function signalFor(key: string) {
  let s = signals.get(key);
  if (!s) signals.set(key, (s = createSignal<number | undefined>(prices.get(key))));
  return s;
}

export function pushTicks(batch: [string, string, number][]) {
  let changed = false;
  for (const [e, t, p] of batch) {
    const key = tickKey(e, t);
    if (prices.get(key) !== p) { prices.set(key, p); signals.get(key)?.[1](p); changed = true; }
  }
  if (changed) { version++; subs.forEach((f) => f()); }
}

// Totals are worked out from every price and redraw whole panels, so they follow at most four times a second.
const [slow, setSlow] = createSignal(0);
let waiting: ReturnType<typeof setTimeout> | undefined;
subs.add(() => { waiting ??= setTimeout(() => { waiting = undefined; setSlow(version); }, 250); });

/** Read this inside whatever adds up prices. It stands still while its screen is not showing. */
export function useTickVersion(): Accessor<number> {
  const shown = useShown();
  return createMemo<number>((before) => (shown() ? slow() : before), 0);
}

export function useLtp(ex: () => string | undefined, token: () => string | undefined): Accessor<number | undefined> {
  const shown = useShown();
  const [price, setPrice] = createSignal<number | undefined>(undefined);
  createEffect(() => {
    const e = ex(), t = token();
    if (!shown()) return;
    if (!e || !t) return void setPrice(undefined);
    const read = signalFor(tickKey(e, t))[0];
    createEffect(() => setPrice(read()));
  });
  return price;
}
export const getLtp = (ex: string, token: string) => prices.get(tickKey(ex, token));
