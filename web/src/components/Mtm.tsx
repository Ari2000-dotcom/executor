import { sgn } from "../api";

/** The day's MTM as one boxed figure, the way brokers show it. */
export default function MtmFigure(props: { value: number | null; label?: string }) {
  return (
    <span class="figure" title={(props.label ?? "MTM") === "MTM" ? "Day MTM: open and closed positions together" : undefined}>
      <span class="text-[11px] font-medium text-muted">{props.label ?? "MTM"}</span>
      <span class={`num text-[14px] font-semibold ${props.value === null || props.value === 0 ? "text-text" : props.value > 0 ? "text-up" : "text-down"}`}>{props.value === null ? "-" : sgn(props.value)}</span>
    </span>
  );
}
