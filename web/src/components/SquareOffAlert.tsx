// After 3:25 PM India time every net position has to be zero. This pops up on every page when one is not.
// It can be tucked into a small tab at the edge, but never dismissed while something is still open.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getAccount, setAccount, type SquareOff } from "../api";
import { contractOf } from "../contract";
import { ContractName } from "./NoteDetail";

/** Only used when the server cannot be asked: is it past 3:25 PM in India? */
const pastCutoff = () => {
  const t = new Date(Date.now() + 5.5 * 3600_000);
  return t.getUTCHours() * 60 + t.getUTCMinutes() >= 15 * 60 + 25;
};

const NARROW = "(max-width: 1180px)";
const useNarrow = () => useSyncExternalStore(
  (f) => { const q = matchMedia(NARROW); q.addEventListener("change", f); return () => q.removeEventListener("change", f); },
  () => matchMedia(NARROW).matches,
);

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

  // Hiding covers only what was on screen then: anything new pops the card up again.
  const keys = [
    ...open.map((p) => `${p.account}|${p.exchange}|${p.symbol}|${p.product}`),
    ...unchecked.map((u) => `unchecked|${u.label}`),
    ...(cannotAsk ? ["cannot-ask"] : []),
  ];
  const [hidden, setHidden] = useState<string[]>([]);
  // Where the full card would lie over the order ticket and its Buy button, it waits as the tab until asked for.
  const narrow = useNarrow();
  const [asked, setAsked] = useState(false);
  const tucked = (narrow && !asked) || keys.every((k) => hidden.includes(k));
  const now = keys.join();

  // Forget what has been closed, so that the same position opening again counts as new.
  useEffect(() => {
    setHidden((h) => (h.every((k) => keys.includes(k)) ? h : h.filter((k) => keys.includes(k))));
  }, [now]);

  // the pop-up notifications stack above this card, never on it
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = card.current;
    const root = document.documentElement.style;
    if (!el) return void root.removeProperty("--sq-h");
    const watch = new ResizeObserver(() => root.setProperty("--sq-h", `${el.offsetHeight + 8}px`));
    watch.observe(el);
    return () => { watch.disconnect(); root.removeProperty("--sq-h"); };
  }, [tucked, !keys.length]);

  if (!keys.length) return null;

  const title = open.length ? `${open.length} position${open.length > 1 ? "s" : ""} still open` : "Square-off not fully checked";
  const tone = open.length ? "bg-alarm text-alarm-ink" : "bg-warn text-warn-ink";

  if (tucked) {
    return (
      <button ref={(el) => { card.current = el; }} className={`toast fixed bottom-9 right-0 z-40 flex items-center gap-2 rounded-l-md py-2 pl-2 pr-3 text-xs font-semibold shadow-pop ${tone}`}
        onClick={() => { setHidden([]); setAsked(true); }} aria-label={`Show warning: ${title}`}>
        <ChevronLeft size={14} aria-hidden />
        <span className="h-2 w-2 rounded-full bg-current" />
        {open.length ? `${open.length} open` : "Check"}
      </button>
    );
  }

  return (
    <div ref={(el) => { card.current = el; }} role="alert" className="toast panel fixed bottom-9 right-3 z-40 w-[330px] max-w-[94vw] overflow-hidden shadow-pop">
      <div className={`flex items-center gap-2 py-2 pl-3 pr-1.5 ${tone}`}>
        <span className="h-2 w-2 shrink-0 rounded-full bg-current" />
        <span className="flex-1 text-[13px] font-semibold">{title}</span>
        <button className="rounded p-1 hover:bg-scrim" onClick={() => { setHidden(keys); setAsked(false); }} aria-label="Hide warning" title="Hide to the edge">
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
      {open.length > 0 && (
        <>
          <div className="px-3 pt-2 text-xs text-ink2">It is past 3:25 PM. Net quantity must be zero.</div>
          <ul className="mt-1.5 max-h-[168px] overflow-y-auto">
            {open.map((p) => (
              <li key={`${p.account}|${p.exchange}|${p.symbol}|${p.product}`}>
                <button className="num flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs hover:bg-hover" onClick={() => show(p.account)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-text">{(() => { const c = contractOf(p.symbol); return c ? <ContractName c={c} code={p.symbol} /> : p.symbol; })()}</span>
                    <span className="block truncate text-[11px] text-muted">{p.label} · {p.product}</span>
                  </span>
                  <span className={`font-semibold ${p.net > 0 ? "text-up" : "text-down"}`}>{p.net > 0 ? "+" : ""}{p.net}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {(unchecked.length > 0 || cannotAsk) && (
        <div className="border-t border-line bg-warn px-3 py-2 text-xs text-warn-ink">
          <span style={{ fontWeight: 500 }}>After 3:25 PM, but not everything could be checked. Look in the Angel One app.</span>{" "}
          {cannotAsk ? "Executor is not answering." : unchecked.map((u) => `${u.label}: ${u.reason}`).join("  ")}
        </div>
      )}
      {open.length > 0 && (
        <div className="border-t border-line p-2">
          <button className="btn btn-sm w-full justify-center bg-alarm text-alarm-ink" onClick={() => show(open[0].account)}>Show positions</button>
        </div>
      )}
    </div>
  );
}
