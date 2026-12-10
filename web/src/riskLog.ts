// Writes the checker's findings and the 3:25 PM square off check into the notification log as they change.
import { useEffect } from "react";
import { getAccount, type Issue, type SquareOff } from "./api";
import { useApp } from "./store";
import { riskChanges, type Finding } from "./notify";

export function useRiskLog(issues: Issue[] | undefined, squareOff: SquareOff | undefined) {
  const { notify } = useApp();

  useEffect(() => {
    if (!issues) return;
    const found: Finding[] = issues.map((i) => ({
      // a count inside the title ("6 orders were rejected") going up is not a new finding
      key: `${i.symbol}|${i.title.replace(/^\d+ /, "")}`, level: i.level === "danger" ? "error" : i.level === "warn" ? "warn" : "info",
      cat: "risk", title: `${i.symbol}: ${i.title}`, message: i.detail,
    }));
    // oldest first, so the log reads newest first like everything else
    for (const d of riskChanges(`issues-${getAccount()}`, found).reverse()) notify(d, false);
  }, [issues, notify]);

  useEffect(() => {
    if (!squareOff?.due) return;
    const found: Finding[] = squareOff.open.map((p) => ({
      key: `${p.account}|${p.exchange}|${p.symbol}|${p.product}`, level: "error", cat: "risk", account: p.label,
      title: `${p.symbol} still open after 3:25 PM`, facts: { net: `${p.net > 0 ? "+" : ""}${p.net}`, symbol: p.symbol, product: p.product },
    }));
    for (const d of riskChanges("squareoff", found, !squareOff.unchecked.length).reverse()) notify(d, false);
  }, [squareOff, notify]);
}
