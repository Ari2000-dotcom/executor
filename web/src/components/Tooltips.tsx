import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";

type Tip = { text: string; x: number; y: number; above: boolean };

/** One styled tooltip for the whole app: anything with a `title` shows it here in place of the browser's own box. */
export default function Tooltips() {
  const [tip, setTip] = createSignal<Tip | null>(null);
  let box: HTMLDivElement | undefined;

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
  onCleanup(() => {
    hide();
    document.removeEventListener("mouseover", over);
    document.removeEventListener("focusin", over);
    document.removeEventListener("mousedown", hide);
    document.removeEventListener("scroll", hide, true);
  });

  // keep it inside the window
  createEffect(() => {
    const t = tip();
    if (!t) return;
    queueMicrotask(() => {
      if (box) box.style.left = `${Math.max(8, Math.min(t.x - box.offsetWidth / 2, window.innerWidth - box.offsetWidth - 8))}px`;
    });
  });

  return (
    <Show when={tip()} keyed>
      {(t) => <Portal><div ref={box} role="tooltip" class="tip" style={{ top: `${t.y}px`, left: `${t.x}px`, transform: t.above ? "translateY(-100%)" : undefined }}>{t.text}</div></Portal>}
    </Show>
  );
}
