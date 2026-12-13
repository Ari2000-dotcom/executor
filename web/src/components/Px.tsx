import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { inr } from "../api";

/** A price. For a moment after it ticks, the digits take the colour of the move (green up, red down). */
export function Px(props: { value?: number; class?: string }) {
  let prev: number | undefined;
  const [dir, setDir] = createSignal(0);
  createEffect(() => {
    const value = props.value;
    if (value !== undefined && prev !== undefined && value !== prev) {
      setDir(Math.sign(value - prev));
      const t = setTimeout(() => setDir(0), 700);
      onCleanup(() => clearTimeout(t));
    }
    prev = value;
  });
  // a new element for each move, so the flash starts again
  const key = createMemo(() => (dir() ? String(props.value) : "x"));
  return <Show when={key()} keyed>{(_) => <span class={`num ${dir() > 0 ? "tick-up" : dir() < 0 ? "tick-down" : ""} ${props.class ?? ""}`}>{props.value ? inr(props.value) : "-"}</span>}</Show>;
}
