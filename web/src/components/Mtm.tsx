import { sgn } from "../api";

/** The day's MTM as one boxed figure, the way brokers show it. */
export default function MtmFigure({ value, label = "MTM" }: { value: number | null; label?: string }) {
  return (
    <span className="figure" title={label === "MTM" ? "Day MTM: open and closed positions together" : undefined}>
      <span className="text-[11px] font-medium text-muted">{label}</span>
      <span className={`num text-[14px] font-semibold ${value === null || value === 0 ? "text-text" : value > 0 ? "text-up" : "text-down"}`}>{value === null ? "-" : sgn(value)}</span>
    </span>
  );
}
