/** How orders are narrowed down. The controls are in components/FilterButton.tsx. */
import { found } from "../api";

export type F = { under: string; expiry: string; opt: string; product: string; side: string; q: string };
export const F0: F = { under: "", expiry: "", opt: "", product: "", side: "", q: "" };
export type Facts = { under: string; expiry?: string; opt: string; product: string; side?: string; text: string };

export function matches(f: F, x: Facts) {
  return (!f.under || x.under === f.under) && (!f.expiry || x.expiry === f.expiry) && (!f.opt || x.opt === f.opt) &&
    (!f.product || x.product === f.product) && (!f.side || x.side === f.side) && (!f.q || found(f.q, x.text));
}

export type GroupBy = "none" | "hour" | "under" | "expiry" | "account" | "instrument";
