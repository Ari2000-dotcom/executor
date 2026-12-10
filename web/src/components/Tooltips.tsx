import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Tip = { text: string; x: number; y: number; above: boolean };

/** One styled tooltip for the whole app: anything with a `title` shows it here in place of the browser's own box. */
export default function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    const hide = () => { window.clearTimeout(timer); current = null; setTip(null); };
    const over = (e: Event) => {
      const el = (e.target as Element).closest?.<HTMLElement>("[title], [data-tip]") ?? null;
      if (el) {
        // take the title over so the browser does not draw its own as well
        const title = el.getAttribute("title");
        if (title !== null) {
          el.dataset.tip = title;
          if (!el.textContent?.trim() && !el.getAttribute("aria-label")) el.setAttribute("aria-label", title);
          el.removeAttribute("title");
        }
      }
      if (el === current) return;
      hide();
      const text = el?.dataset.tip;
      if (!el || !text || el.hasAttribute("data-notip")) return;
      current = el;
      timer = window.setTimeout(() => {
        if (!el.isConnected) return;
        const r = el.getBoundingClientRect();
        const above = r.bottom + 60 > window.innerHeight;
        setTip({ text, x: r.left + r.width / 2, y: above ? r.top - 8 : r.bottom + 8, above });
      }, 350);
    };
    document.addEventListener("mouseover", over);
    document.addEventListener("focusin", over);
    document.addEventListener("mousedown", hide);
    document.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("mouseover", over);
      document.removeEventListener("focusin", over);
      document.removeEventListener("mousedown", hide);
      document.removeEventListener("scroll", hide, true);
    };
  }, []);

  // keep it inside the window
  useEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const w = el.offsetWidth;
    el.style.left = `${Math.max(8, Math.min(tip.x - w / 2, window.innerWidth - w - 8))}px`;
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={box} role="tooltip" className="tip" style={{ top: tip.y, left: tip.x, transform: tip.above ? "translateY(-100%)" : undefined }}>{tip.text}</div>,
    document.body,
  );
}
