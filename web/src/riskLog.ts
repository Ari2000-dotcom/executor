// Writes the checker's findings and the 3:25 PM square off check into the notification log as they change.
import { createEffect, untrack } from "solid-js";
import { getAccount, type Issue, type Screened, type SquareOff } from "./api";
import { useApp } from "./store";
import { riskChanges, type Finding } from "./notify";

export function useRiskLog(issues: () => Issue[] | undefined, squareOff: () => SquareOff | undefined, screened: () => Screened[] | undefined) {
  const app = useApp();

  // the accounts not on screen: their stop losses are watched by the server
  createEffect(() => {
    const accounts = screened();
    if (!accounts) return;
    const found: Finding[] = accounts.filter((a) => a.account !== getAccount()).flatMap((a) =>
      a.issues.filter((i) => i.confirmed && i.level !== "info").map((i): Finding => ({
        key: `${a.account}|${i.symbol}|${i.title.replace(/^\d+ /, "")}`, level: i.level === "danger" ? "error" : "warn",
        cat: "risk", account: a.label, title: `${a.label}: ${i.symbol}: ${i.title}`, message: i.detail,
      })));
    // a finding is only called gone when every account was read
    const whole = accounts.every((a) => a.loggedIn && !a.error && a.age !== null);
    untrack(() => { for (const d of riskChanges("screener", found, whole).reverse()) app.notify(d, false); });
  });

  createEffect(() => {
    const now = issues();
    if (!now) return;
    const found: Finding[] = now.map((i) => ({
      // a count inside the title ("6 orders were rejected") going up is not a new finding
      key: `${i.symbol}|${i.title.replace(/^\d+ /, "")}`, level: i.level === "danger" ? "error" : i.level === "warn" ? "warn" : "info",
      cat: "risk", title: `${i.symbol}: ${i.title}`, message: i.detail,
    }));
    // oldest first, so the log reads newest first like everything else
    untrack(() => { for (const d of riskChanges(`issues-${getAccount()}`, found).reverse()) app.notify(d, false); });
  });

  createEffect(() => {
    const s = squareOff();
    if (!s?.due) return;
    const found: Finding[] = s.open.map((p) => ({
      key: `${p.account}|${p.exchange}|${p.symbol}|${p.product}`, level: "error", cat: "risk", account: p.label,
      title: `${p.symbol} still open after 3:25 PM`, facts: { net: `${p.net > 0 ? "+" : ""}${p.net}`, symbol: p.symbol, product: p.product },
    }));
    untrack(() => { for (const d of riskChanges("squareoff", found, !s.unchecked.length).reverse()) app.notify(d, false); });
  });
}
