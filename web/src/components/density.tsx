import { createSignal, onCleanup } from "solid-js";

/** How tall table rows are by default; the Appearance panel can make every table tighter. */
export type Density = "roomy" | "compact" | "tight";

/** Size of an element, kept up to date. Put the first value on the element's `ref`. */
export function useBox() {
  const [size, setSize] = createSignal({ w: 0, h: 0 }, { equals: (a, b) => a.w === b.w && a.h === b.h });
  let ro: ResizeObserver | undefined;
  const ref = (el: HTMLElement) => {
    // a hidden element measures nothing: keep the last real size
    ro = new ResizeObserver(([e]) => {
      const w = Math.floor(e.contentRect.width), h = Math.floor(e.contentRect.height);
      if (w || h) setSize({ w, h });
    });
    ro.observe(el);
  };
  onCleanup(() => ro?.disconnect());
  return [ref, size] as const;
}
