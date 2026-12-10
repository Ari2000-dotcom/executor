// The MTM figure in the top bar. Click it for how the day has gone and to set a loss limit and a target.
import { useEffect, useRef, useState } from "react";
import { inr, sgn, type Position } from "../api";
import { useApp } from "../store";
import { record, setLimit, useDay, type Crossed, type Day } from "../day";
import { useTickVersion } from "../ticks";
import { clockOf } from "../notify";
import { useEscape } from "../overlay";
import { setGuards, useGuards } from "../guards";
import MtmFigure from "./Mtm";
import { livePnl } from "./PositionsTable";

const mtmOf = (positions: Position[]) => positions.reduce((s, p) => s + livePnl(p), 0);
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-text");

/** The line of the day, with zero marked: above it is profit. */
function Spark({ points, now }: { points: [number, number][]; now: number }) {
  const values = [...points.map((p) => p[1]), now];
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values), range = top - bottom || 1;
  const y = (v: number) => 4 + ((top - v) / range) * 62;
  const line = values.map((v, i) => `${((i / Math.max(1, values.length - 1)) * 300).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 300 70" preserveAspectRatio="none" className="money h-[70px] w-full" role="img" aria-label="MTM through the day">
      <line x1="0" x2="300" y1={y(0)} y2={y(0)} stroke="var(--line-strong)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <polyline points={line} fill="none" stroke={now >= 0 ? "var(--up)" : "var(--down)"} strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Limit({ which, label, value, fired }: { which: Crossed; label: string; value: number | null; fired: boolean }) {
  const [text, setText] = useState(value ? String(value) : "");
  const typed = Number(text) > 0 ? Number(text) : null;
  return (
    <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); setLimit(which, typed); }}>
      <label className="min-w-0 flex-1 text-[12px]" htmlFor={`limit-${which}`}>{label}{fired && <span className="ml-2 font-semibold text-warn-ink">reached</span>}</label>
      <input id={`limit-${which}`} className="input num !h-[28px] !w-[100px] text-right" inputMode="numeric" placeholder="Rs" value={text} onChange={(e) => setText(e.target.value.replace(/\D/g, ""))} />
      <button type="submit" className="btn-ghost btn-sm w-[58px]" disabled={typed === value}>{typed === null && value ? "Remove" : "Set"}</button>
    </form>
  );
}

/** Limits that stop a new order before it is sent. */
function Guard() {
  const g = useGuards();
  const [text, setText] = useState(g.maxLots ? String(g.maxLots) : "");
  const typed = Number(text) > 0 ? Number(text) : null;
  return (
    <div className="space-y-1.5 border-t border-line px-3 py-2" aria-label="Order guards" title="Checked in this browser, on the order ticket and the basket. Exit, stop loss and cancel are never blocked.">
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); setGuards({ maxLots: typed }); }}>
        <label className="min-w-0 flex-1 text-[12px]" htmlFor="guard-lots">Block orders above (lots)</label>
        <input id="guard-lots" className="input num !h-[28px] !w-[100px] text-right" inputMode="numeric" placeholder="Lots" value={text} onChange={(e) => setText(e.target.value.replace(/\D/g, ""))} />
        <button type="submit" className="btn-ghost btn-sm w-[58px]" disabled={typed === g.maxLots}>{typed === null && g.maxLots ? "Remove" : "Set"}</button>
      </form>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={g.lock} onChange={(e) => setGuards({ lock: e.target.checked })} />Stop new orders once the loss limit is reached
      </label>
    </div>
  );
}

function Body({ d, now }: { d: Day; now: number }) {
  const high = Math.max(d.points.length ? d.high : now, now), low = Math.min(d.points.length ? d.low : now, now);
  const figures: [string, number][] = [["Now", now], ["High", high], ["Low", low], ["From high", now - high]];
  return (
    <>
      <dl className="side-figures two">
        {figures.map(([name, v]) => <div key={name}><dt>{name}</dt><dd className={`num money !text-[13px] ${tone(v)}`}>{sgn(v)}</dd></div>)}
      </dl>
      <div className="px-3 pt-2"><Spark points={d.points} now={now} /></div>
      <div className="px-3 pb-2 text-[11px] text-muted">{d.points.length ? `Since ${clockOf(d.points[0][0])} IST` : "Starting now"} · this account, while Executor is open</div>
      <div className="space-y-1.5 border-t border-line px-3 py-2">
        <Limit which="loss" label="Warn at a day loss of" value={d.loss} fired={d.lossFired} />
        <Limit which="target" label="Warn at a day profit of" value={d.target} fired={d.targetFired} />
        <div className="text-[11px] text-muted">A warning only. Nothing is closed for you.</div>
      </div>
      <Guard />
    </>
  );
}

export default function DayPanel({ positions }: { positions: Position[] }) {
  const { notify } = useApp();
  useTickVersion();
  const d = useDay();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const now = mtmOf(positions);

  // looked at every two seconds from the latest book and prices
  const latest = useRef(positions);
  latest.current = positions;
  useEffect(() => {
    const look = () => {
      if (!latest.current.length) return;
      const value = mtmOf(latest.current);
      for (const which of record(value)) {
        notify({
          level: which === "loss" ? "error" : "warn", cat: "risk",
          title: which === "loss" ? "Day loss limit reached" : "Day profit target reached",
          message: `Day MTM is ${sgn(value)}. Nothing was closed.`,
        }, true);
      }
    };
    look();
    const t = window.setInterval(look, 2000);
    return () => clearInterval(t);
  }, [notify]);

  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);
  useEscape(() => setOpen(false), open);

  return (
    <div className="relative flex items-center" ref={box}>
      <button type="button" className={`day-chip ${d.lossFired ? "hit" : ""}`} aria-label="Day profit and loss" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        title={open ? undefined : d.loss ? `Warns at a loss of Rs ${inr(d.loss)}` : "Click for the day's high, low and loss limit"}>
        <MtmFigure value={now} />
      </button>
      {open && (
        <div className="pop panel absolute right-0 top-full z-40 mt-1 w-[340px] max-w-[92vw] overflow-hidden whitespace-normal !border-line-strong text-text shadow-pop">
          <Body d={d} now={now} />
        </div>
      )}
    </div>
  );
}
