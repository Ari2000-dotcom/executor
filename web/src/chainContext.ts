// What the option chain on screen is showing, so an order window opened over it starts on that underlying.
import { createSignal } from "solid-js";
import type { Instr } from "./api";

export type ChainContext = { under: string; expiry: string; items: Instr[]; middle: number };
export const [chainContext, setChainContext] = createSignal<ChainContext | null>(null);

const MOST = 14;

/**
 * The chain's contracts for what has been typed: nothing typed gives the strikes around the money, "25800" or
 * "25800 pe" narrows to them. null means the words ask for something else, so the whole list is searched.
 */
export function fromChain(c: ChainContext, typed: string): Instr[] | null {
  const text = typed.toUpperCase().replace(c.under.toUpperCase(), " ");
  const parts = /^\s*(\d*)\s*(C|P|CE|PE)?\s*$/.exec(text);
  if (!parts) return null;
  const [, strike, kind] = parts;
  const strikes = [...new Set(c.items.map((i) => i.strike))].sort((a, b) => a - b);
  const middle = strikes.indexOf(c.middle);
  const near = new Set(strike
    ? strikes.filter((k) => String(k).startsWith(strike)).sort((a, b) => Math.abs(a - c.middle) - Math.abs(b - c.middle)).slice(0, MOST / 2)
    : strikes.slice(Math.max(0, middle - 3), middle + 4));
  return c.items.filter((i) => near.has(i.strike) && (!kind || i.symbol.endsWith(kind[0] === "C" ? "CE" : "PE"))).sort((a, b) => a.strike - b.strike || a.symbol.localeCompare(b.symbol));
}
