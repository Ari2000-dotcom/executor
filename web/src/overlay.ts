// Panels and dialogs that lie over the app.
import { useEffect, useRef } from "react";
import { useShown } from "./screen";

const stack: { current: () => void }[] = [];
let listening = false;

/**
 * Escape closes one thing: the one opened last. Without this one press closed everything at once, and a half filled
 * stop loss went with the panel that was over it.
 */
export function useEscape(close: () => void, open = true) {
  const latest = useRef(close);
  latest.current = close;
  const on = useShown() && open;
  useEffect(() => {
    if (!listening) {
      listening = true;
      window.addEventListener("keydown", (e) => { if (e.key === "Escape") stack[stack.length - 1]?.current(); });
    }
    if (!on) return;
    stack.push(latest);
    return () => { stack.splice(stack.indexOf(latest), 1); };
  }, [on]);
}

const SIDE = "ex-side-panel";
/** The side panels share the right edge, so opening one shuts the other. */
export function useOnlySidePanel(name: string, open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    const other = (e: Event) => { if ((e as CustomEvent<string>).detail !== name) latest.current(); };
    window.addEventListener(SIDE, other);
    return () => window.removeEventListener(SIDE, other);
  }, [name]);
  useEffect(() => { if (open) window.dispatchEvent(new CustomEvent(SIDE, { detail: name })); }, [name, open]);
}
