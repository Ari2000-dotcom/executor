// What a set of option legs of one underlying and expiry is worth at expiry, at each price of the underlying.
// Open quantity only, before brokerage and taxes. It says nothing about the value before expiry.

export type Leg = { kind: "CE" | "PE"; strike: number; /** + bought, - sold */ units: number; avg: number };

export const payoffAt = (legs: Leg[], price: number) =>
  legs.reduce((s, l) => s + l.units * (Math.max(0, l.kind === "CE" ? price - l.strike : l.strike - price) - l.avg), 0);

export type Shape = {
  /** null: no ceiling */
  maxProfit: number | null; maxLoss: number | null;
  breakevens: number[]; from: number; to: number;
};

export function shapeOf(legs: Leg[]): Shape {
  const strikes = [...new Set(legs.map((l) => l.strike))].sort((a, b) => a - b);
  // the line only bends at a strike, so zero, the strikes and one far point say everything about it
  const corners = [0, ...strikes];
  const slope = legs.reduce((s, l) => s + (l.kind === "CE" ? l.units : 0), 0); // beyond the highest strike
  const values = corners.map((p) => payoffAt(legs, p));
  const maxProfit = slope > 0 ? null : Math.max(...values);
  const maxLoss = slope < 0 ? null : Math.max(0, -Math.min(...values));

  const breakevens: number[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const a = values[i], b = values[i + 1];
    if (a !== 0 && a * b < 0) breakevens.push(corners[i] + ((corners[i + 1] - corners[i]) * a) / (a - b));
    else if (b === 0 && a !== 0) breakevens.push(corners[i + 1]);
  }
  const last = values[values.length - 1], top = strikes[strikes.length - 1];
  if (slope !== 0 && last * slope < 0) breakevens.push(top - last / slope);

  const marks = [...strikes, ...breakevens];
  const low = Math.min(...marks), high = Math.max(...marks);
  const pad = Math.max((high - low) * 0.35, high * 0.012);
  return { maxProfit, maxLoss, breakevens, from: Math.max(0, low - pad), to: high + pad };
}
