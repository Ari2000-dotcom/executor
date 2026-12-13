// Turns what the server's screener saw into one line per position, worst first.
import type { Position, Screened } from "./api";

export type Cover = "Protected" | "No stop loss" | "Only part covered" | "Stop loss too big" | "Wrong side" | "Trigger already passed" | "Stop loss, no position";
export type ScreenRow = {
  id: string; account: string; label: string; symbol: string; position?: Position;
  cover: Cover; detail: string;
  /** 0 act now, 1 look at it, 2 fine */
  rank: 0 | 1 | 2;
};

export function screenRows(accounts: Screened[]): ScreenRow[] {
  const rows: ScreenRow[] = [];
  for (const a of accounts) {
    const of = (symbol: string, start: string) => a.issues.find((i) => i.symbol === symbol && i.title.startsWith(start));
    for (const p of a.positions) {
      const size = Math.abs(p.net), covered = p.sl_qty + 0;
      const wrong = of(p.symbol, "A stop loss is on the wrong side"), passed = of(p.symbol, "Stop loss trigger is already past");
      const [cover, rank, detail]: [Cover, 0 | 1 | 2, string] =
        wrong ? ["Wrong side", 0, wrong.detail]
        : covered > size ? ["Stop loss too big", 0, `${covered} units of stop loss on ${size}: the extra ${covered - size} would open a new position`]
        : passed ? ["Trigger already passed", 0, passed.detail]
        : covered === 0 ? ["No stop loss", 1, `${size} units are unprotected`]
        : covered < size ? ["Only part covered", 1, `${size - covered} units are unprotected`]
        : ["Protected", 2, ""];
      rows.push({ id: `${a.account}|${p.key}`, account: a.account, label: a.label, symbol: p.symbol, position: p, cover, rank, detail });
    }
    for (const i of a.issues.filter((i) => i.title === "Stop loss without a position"))
      rows.push({ id: `${a.account}|${i.symbol}|orphan`, account: a.account, label: a.label, symbol: i.symbol, cover: "Stop loss, no position", rank: 0, detail: i.detail });
  }
  return rows.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label) || a.symbol.localeCompare(b.symbol));
}

/** Accounts whose stop losses are not known just now, and why. */
export const unchecked = (accounts: Screened[]) => accounts.flatMap((a) =>
  !a.loggedIn ? [{ label: a.label, why: "not logged in" }]
  : a.error ? [{ label: a.label, why: a.error.title }]
  : a.age === null ? [{ label: a.label, why: "not checked yet" }]
  : a.age > 60 ? [{ label: a.label, why: `last checked ${a.age} seconds ago` }]
  : []);
