import { Show } from "solid-js";
import { daysLeft } from "../api";

/** How close an expiry is, in a word. Today and tomorrow stand out. */
export default function DaysLeft(props: { expiry?: string }) {
  const d = () => daysLeft(props.expiry);
  return (
    <Show when={d() !== null}>
      <span class={`days ${d()! <= 1 ? "soon" : ""}`} title={d() === 0 ? "Expires today" : `Expires in ${d()} day${d()! > 1 ? "s" : ""}`}>{d() === 0 ? "Today" : `${d()}d`}</span>
    </Show>
  );
}
