import { num } from "./api";

/** Stop loss LIMIT order: the trigger starts it, the limit is the worst price it may fill at, `gap` rupees further out.
 *  Sold at 10 with 50%: trigger 15, gap 5, limit 20. Bought at 100 with 20%: trigger 80, gap 5, limit 75. */
export function slPlan(o: { entryIsBuy: boolean; ref: number; mode: "pct" | "price"; pct: string; price: string; gap: string; tick: number }) {
  const tick = o.tick > 0 ? o.tick : 0.05;
  const rt = (x: number) => Math.round(x / tick) * tick;
  const gap = num(o.gap);
  const trigger = o.mode === "pct" ? (o.ref ? rt(o.entryIsBuy ? o.ref * (1 - num(o.pct) / 100) : o.ref * (1 + num(o.pct) / 100)) : 0) : num(o.price);
  const limit = trigger && gap > 0 ? rt(o.entryIsBuy ? trigger - gap : trigger + gap) : 0;
  let error: string | null = null;
  if (!trigger) error = o.mode === "pct" ? "Enter the stop loss distance in %. It works from the entry price, so wait for the price to show." : "Enter the stop loss trigger price.";
  else if (!(gap > 0)) error = "Enter the gap in rupees between the trigger and the limit price, for example 5.";
  else if (o.ref && ((o.entryIsBuy && trigger >= o.ref) || (!o.entryIsBuy && trigger <= o.ref)))
    error = `For a ${o.entryIsBuy ? "buy" : "sell"} entry the trigger must be ${o.entryIsBuy ? "below" : "above"} the entry price (${o.ref.toFixed(2)}).`;
  else if (limit <= 0) error = "The limit price would be zero or less. Use a smaller gap.";
  return { trigger, limit, error };
}

/** The stop loss settings are asked once and remembered, so the second leg of a straddle opens with the same ones. */
export type SlPrefs = { pct: string; gap: string };
const PREF_KEY = "ex-sl-prefs";
export const loadSl = (): SlPrefs => {
  try { return { pct: "50", gap: "", ...JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}") }; } catch { return { pct: "50", gap: "" }; }
};
export const saveSl = (p: Partial<SlPrefs>) => localStorage.setItem(PREF_KEY, JSON.stringify({ ...loadSl(), ...p }));
export const loadGap = () => loadSl().gap;
export const saveGap = (g: string) => saveSl({ gap: g });
