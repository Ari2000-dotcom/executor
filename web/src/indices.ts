// The index levels, read from the same live feed as everything else. Tokens are Angel One's for the three indices.
import { useLtp } from "./ticks";
import { want } from "./watch";

export const INDICES = [
  { name: "NIFTY", exchange: "NSE", token: "99926000" },
  { name: "BANKNIFTY", exchange: "NSE", token: "99926009" },
  { name: "SENSEX", exchange: "BSE", token: "99919000" },
] as const;
want("indices", INDICES.map((i) => ({ exchange: i.exchange, token: i.token })));

/** the level of the index an option is written on, when there is one */
export function useSpot(under: () => string) {
  const i = () => INDICES.find((x) => x.name === under());
  return useLtp(() => i()?.exchange, () => i()?.token);
}

/** "42 points in the money", for a call or put at this strike */
export function moneyness(kind: "CE" | "PE", strike: number, spot: number) {
  const gap = kind === "CE" ? spot - strike : strike - spot;
  const points = Math.round(Math.abs(gap)).toLocaleString("en-IN");
  return Math.abs(gap) < strike * 0.001 ? "At the money" : `${points} points ${gap > 0 ? "in" : "out of"} the money`;
}
