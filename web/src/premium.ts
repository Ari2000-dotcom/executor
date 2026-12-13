// Option money: premium × quantity. A seller receives it (credit), a buyer pays it (debit).
// All figures are before brokerage and taxes. Profit and loss limits are for one leg held to expiry.
import { contractOf } from "./contract";

export type Option = { kind: "CE" | "PE"; strike: number };
export function optionOf(symbol: string, strike?: number): Option | null {
  const c = contractOf(symbol);
  const kind = c?.kind ?? (/(CE|PE)$/.exec(symbol)?.[1] as "CE" | "PE" | undefined);
  // the instrument list's strike first: a code alone can be read two ways across brokers
  const at = Number(strike || c?.strike || 0);
  return (kind === "CE" || kind === "PE") && at > 0 ? { kind, strike: at } : null;
}

/** where the option, held to expiry, neither makes nor loses */
export const breakeven = (o: Option, price: number) => (o.kind === "CE" ? o.strike + price : o.strike - price);

/** null: there is no ceiling */
export function limits(o: Option, price: number, units: number, selling: boolean): { gain: number | null; loss: number | null } {
  const premium = price * units;
  // the furthest a put can go is to zero; a call can rise without end
  const move = o.kind === "PE" ? Math.max(0, o.strike - price) * units : null;
  return selling ? { gain: premium, loss: move } : { gain: move, loss: premium };
}

type Leg = { symbol: string; net: number; avg: number; open: boolean; _strike?: number };
/** Premium of open option positions at their average price: received on what is short, paid on what is long. */
export function premiumOf(legs: Leg[]) {
  let received = 0, paid = 0, count = 0;
  for (const p of legs) {
    if (!p.open || !p.avg || !optionOf(p.symbol, p._strike)) continue;
    count++;
    if (p.net < 0) received += p.avg * -p.net; else paid += p.avg * p.net;
  }
  return { received, paid, net: received - paid, count };
}
