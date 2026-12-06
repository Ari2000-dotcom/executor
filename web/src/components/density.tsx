import { useEffect, useRef, useState } from "react";
import { SegInline } from "./ui";

/** How tall rows are. Roomy has two-line cells; compact and tight are one line. No level goes below 30px with 13px text. */
export type Density = "roomy" | "compact" | "tight";
export type Pref = "auto" | Density;
const ROW: Record<Density, number> = { roomy: 54, compact: 37, tight: 31 };
const HEAD = 42; // table header
const GROUP = 31; // group heading row

/** Size of an element, kept up to date. */
export function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [s, setS] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setS({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, s] as const;
}

/** Auto: the roomiest level where every row fits without scrolling. Falls back to tight, which then scrolls. */
export function pickDensity(pref: Pref, height: number, rows: number, groups = 0, roomyExtra = 0): Density {
  if (pref !== "auto") return pref;
  const free = height - HEAD;
  if (rows * ROW.roomy + roomyExtra * 26 + groups * GROUP <= free) return "roomy";
  if (rows * ROW.compact + groups * GROUP <= free) return "compact";
  return "tight";
}

export function usePref(key: string, initial: Pref = "auto") {
  const [p, setP] = useState<Pref>(() => (localStorage.getItem(key) as Pref) || initial);
  return [p, (v: Pref) => { localStorage.setItem(key, v); setP(v); }] as const;
}

export function DensityControl({ value, onChange }: { value: Pref; onChange: (p: Pref) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 text-xs text-muted">
      <span>Rows</span>
      <SegInline value={value} onChange={onChange} items={[
        { id: "auto", label: "Auto", hint: "Picks the roomiest row size that still shows every row without scrolling" },
        { id: "roomy", label: "Roomy", hint: "Two-line rows" },
        { id: "compact", label: "Compact", hint: "One line per row" },
        { id: "tight", label: "Tight", hint: "One line, smallest spacing" },
      ]} />
    </div>
  );
}
