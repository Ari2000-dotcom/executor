// Panels and dialogs that lie over the app.
import { createEffect, onCleanup } from "solid-js";
import { useShown } from "./screen";

const stack: (() => void)[] = [];
let listening = false;

/**
 * Escape closes one thing: the one opened last. Without this one press closed everything at once, and a half filled
 * stop loss went with the panel that was over it.
 */
export function useEscape(close: () => void, open: () => boolean = () => true) {
  const shown = useShown();
  createEffect(() => {
    if (!listening) {
      listening = true;
      window.addEventListener("keydown", (e) => { if (e.key === "Escape") stack[stack.length - 1]?.(); });
    }
    if (!(shown() && open())) return;
    const mine = () => close();
    stack.push(mine);
    onCleanup(() => { stack.splice(stack.indexOf(mine), 1); });
  });
}

/** Closes a list or panel when the mouse goes down outside every one of the given elements. */
export function useOutside(open: () => boolean, inside: () => (Node | undefined)[], close: () => void) {
  createEffect(() => {
    if (!open()) return;
    const down = (e: MouseEvent) => { if (!inside().some((el) => el?.contains(e.target as Node))) close(); };
    document.addEventListener("mousedown", down);
    onCleanup(() => document.removeEventListener("mousedown", down));
  });
}

const SIDE = "ex-side-panel";
/** The side panels share the right edge, so opening one shuts the other. */
export function useOnlySidePanel(name: string, open: () => boolean, close: () => void) {
  const other = (e: Event) => { if ((e as CustomEvent<string>).detail !== name) close(); };
  window.addEventListener(SIDE, other);
  onCleanup(() => window.removeEventListener(SIDE, other));
  createEffect(() => { if (open()) window.dispatchEvent(new CustomEvent(SIDE, { detail: name })); });
}
