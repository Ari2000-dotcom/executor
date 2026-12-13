import type { Order } from "../api";
import Flag from "./Flag";

const PROD: Record<string, { label: string; cls: string }> = {
  INTRADAY: { label: "MIS", cls: "mis" },
  CARRYFORWARD: { label: "NRML", cls: "nrml" },
  DELIVERY: { label: "CNC", cls: "cnc" },
  MARGIN: { label: "MTF", cls: "" },
  BO: { label: "BO", cls: "" },
};

const ABOUT: Record<string, string> = {
  INTRADAY: "Intraday: closed the same day", CARRYFORWARD: "Normal: carried forward to later days", DELIVERY: "Cash and carry: delivery", MARGIN: "Margin", BO: "Bracket order: carries its own target and stop loss",
};

export const productWord = (p: string) => PROD[p]?.label ?? p;

/** MIS, NRML, CNC: the short product names traders know, as plain blocks of one width. */
export function ProductTag(props: { p: string }) {
  const t = () => PROD[props.p] ?? { label: props.p, cls: "" };
  return <span class={`prod ${t().cls}`} title={ABOUT[props.p] ?? props.p}>{t().label}</span>;
}

/** An order's state in its colour. A rejection also carries the exclamation mark. */
export function StatusTag(props: { o: Order }) {
  const s = () => props.o._status.toLowerCase();
  const colour = () => (s().includes("reject") ? "text-down" : s().includes("cancel") ? "text-muted" : s().includes("trigger") || props.o._open ? "text-warn-ink"
    : s().includes("complete") ? "text-up" : "text-muted");
  return <span class="state" title={props.o._note || s()}>{s().includes("reject") && <Flag size={13} />}<span class={colour()}>{s().charAt(0).toUpperCase() + s().slice(1)}</span></span>;
}
