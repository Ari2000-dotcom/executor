import type { Order } from "../api";

const PROD: Record<string, { label: string; cls: string }> = {
  INTRADAY: { label: "MIS", cls: "bg-[#3b2f18] text-[#e3ab52]" },
  CARRYFORWARD: { label: "NRML", cls: "bg-[#1c2f47] text-[#6db1ff]" },
  DELIVERY: { label: "CNC", cls: "bg-[#1b3a33] text-up" },
  MARGIN: { label: "MARGIN", cls: "bg-white/8 text-ink2" },
};

/** MIS, NRML, CNC: the short product names traders know. */
export function ProductTag({ p }: { p: string }) {
  const t = PROD[p] ?? { label: p, cls: "bg-white/8 text-ink2" };
  return <span className={`inline-block rounded-[3px] px-1.5 py-[2px] text-[11px] leading-none ${t.cls}`} style={{ letterSpacing: "0.02em" }}>{t.label}</span>;
}

export function StatusTag({ o }: { o: Order }) {
  const s = o._status.toUpperCase();
  const cls = /REJECT/.test(s) ? "bg-down/14 text-down" : /CANCEL/.test(s) ? "bg-white/8 text-ink2" : o._open ? "bg-accent/14 text-accent" : /COMPLETE/.test(s) ? "bg-up/14 text-up" : "bg-white/8 text-ink2";
  return <span className={`inline-block rounded-[3px] px-1.5 py-[2px] text-[11px] leading-none ${cls}`} style={{ letterSpacing: "0.03em" }}>{s}</span>;
}
