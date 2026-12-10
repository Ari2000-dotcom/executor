import { useEffect, useRef, useState } from "react";

/** How tall table rows are by default; the Appearance panel can make every table tighter. */
export type Density = "roomy" | "compact" | "tight";

/** Size of an element, kept up to date. */
export function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [s, setS] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // a hidden element measures nothing: keep the last real size, and do not redraw for the same one
    const ro = new ResizeObserver(([e]) => {
      const w = Math.floor(e.contentRect.width), h = Math.floor(e.contentRect.height);
      if (w || h) setS((old) => (old.w === w && old.h === h ? old : { w, h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, s] as const;
}
