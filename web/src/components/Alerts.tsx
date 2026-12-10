import { useEffect, useRef, useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import Flag from "./Flag";
import { Code } from "./InstrumentCell";
import type { Issue } from "../api";

const LOOK = { danger: "need action", warn: "to review", info: "to note" } as const;

/** The checker's findings as one small button on the top bar. Choosing a finding takes you to its row. */
export default function Alerts({ issues, onShow }: { issues: Issue[]; onShow: (i: Issue) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [open]);

  const count = (level: Issue["level"]) => issues.filter((i) => i.level === level).length;
  const danger = count("danger"), warn = count("warn");
  const tip = issues.length
    ? `${(["danger", "warn", "info"] as const).filter(count).map((l) => `${count(l)} ${LOOK[l]}`).join(" · ")}\n${issues.slice(0, 4).map((i) => `${i.symbol}: ${i.title}`).join("\n")}\nClick to see where`
    : "Stop losses match your positions";

  return (
    <div className="relative flex items-center" ref={box}>
      <button type="button" className={`top-chip ${danger ? "alarm" : ""}`} title={tip} data-notip={open ? "" : undefined} aria-label="Alerts" aria-expanded={open} onClick={() => issues.length && setOpen((o) => !o)}>
        {!issues.length ? <ShieldCheck size={15} aria-hidden className="text-up" /> : <>
          {danger > 0 && <span className="state text-down"><Flag /><b className="num">{danger}</b></span>}
          {warn > 0 && <span className="state text-warn-ink"><Flag level="warn" /><b className="num">{warn}</b></span>}
          {!danger && !warn && <Flag level="info" />}
        </>}
      </button>
      {open && (
        <div className="pop panel absolute right-0 top-full z-40 mt-1 w-[420px] max-w-[92vw] overflow-hidden whitespace-normal !border-line-strong shadow-pop">
          <ul className="max-h-[60vh] overflow-y-auto">
            {issues.map((i, n) => (
                <li key={n} className="border-b border-line last:border-0">
                  <button type="button" className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-hover" onClick={() => { setOpen(false); onShow(i); }}>
                    <span className="mt-0.5 flex"><Flag level={i.level} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-semibold text-bright">{i.title}</span>
                      <span className="my-0.5 flex items-baseline gap-2 text-[12px]"><Code symbol={i.symbol} /></span>
                      <span className="block text-[12px] leading-snug text-muted">{i.detail}</span>
                    </span>
                    <span className="state shrink-0 text-[12px] font-medium text-buy">Show<ArrowRight size={13} aria-hidden /></span>
                  </button>
                </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
