// After 3:25 PM India time every net position has to be zero. This says so loudly, on every page, when one is not.
import { useEffect } from "react";
import { getAccount, setAccount, type SquareOff } from "../api";

/** Only used when the server cannot be asked: is it past 3:25 PM in India? */
const pastCutoff = () => {
  const t = new Date(Date.now() + 5.5 * 3600_000);
  return t.getUTCHours() * 60 + t.getUTCMinutes() >= 15 * 60 + 25;
};

export default function SquareOffAlert({ data, failed, onShow }: { data?: SquareOff; failed: boolean; onShow: () => void }) {
  const open = data?.due ? data.open : [];
  const unchecked = data?.due ? data.unchecked : [];
  const cannotAsk = failed && pastCutoff();

  useEffect(() => {
    if (!open.length) return;
    const before = document.title;
    document.title = `⚠ ${open.length} NOT SQUARED OFF`;
    return () => { document.title = before; };
  }, [open.length]);

  // The positions table shows one account, so switch to the one that is not flat first.
  const show = (account: string) => {
    onShow();
    if (account !== getAccount()) setAccount(account);
  };

  return (
    <>
      {open.length > 0 && (
        <div role="alert" className="shrink-0 border-b border-down bg-alarm px-4 py-2.5 text-alarm-ink">
          <div className="flex items-center gap-3">
            <span className="h-3 w-3 shrink-0 animate-pulse rounded-full bg-alarm-ink" />
            <span className="text-[14px] font-semibold">
              WARNING: {open.length} position{open.length > 1 ? "s are" : " is"} still open after 3:25 PM. Net quantity must be zero.
            </span>
            <span className="flex-1" />
            <button className="btn btn-sm bg-alarm-ink text-alarm" onClick={() => show(open[0].account)}>
              Show positions
            </button>
          </div>
          <ul className="mt-2 flex max-h-[84px] flex-wrap gap-2 overflow-y-auto text-xs">
            {open.map((p) => (
              <li key={`${p.account}|${p.exchange}|${p.symbol}|${p.product}`}>
                <button className="num rounded-sm bg-scrim px-2.5 py-1 hover:brightness-125" onClick={() => show(p.account)}>
                  {p.label} · {p.symbol} · <span style={{ fontWeight: 500 }}>{p.net > 0 ? "+" : ""}{p.net}</span> · {p.product}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(unchecked.length > 0 || cannotAsk) && (
        <div role="alert" className="shrink-0 border-b border-line bg-warn px-4 py-2 text-xs text-warn-ink">
          <span style={{ fontWeight: 500 }}>After 3:25 PM, but not everything could be checked. Look in the Angel One app.</span>{" "}
          {cannotAsk ? "Executor is not answering." : unchecked.map((u) => `${u.label}: ${u.reason}`).join("  ")}
        </div>
      )}
    </>
  );
}
