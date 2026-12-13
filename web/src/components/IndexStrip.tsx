import { For, Show } from "solid-js";
import { inr } from "../api";
import { INDICES, useSpot } from "../indices";
import { Px } from "./Px";

function One(props: { name: string }) {
  const level = useSpot(() => props.name);
  return (
    <Show when={level()}>
      <span class="whitespace-nowrap" title={`${props.name} index, live (${inr(level()!)})`}>{props.name} <Px value={level()} class="font-semibold" /></span>
    </Show>
  );
}

/** The indices in the status bar, on every screen. Nothing shows until a price has arrived. */
export default function IndexStrip() {
  return <span class="status-extra flex gap-3"><For each={INDICES}>{(i) => <One name={i.name} />}</For></span>;
}
