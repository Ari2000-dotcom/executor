import { inr } from "../api";
import { INDICES, useSpot } from "../indices";
import { Px } from "./Px";

function One({ name }: { name: string }) {
  const level = useSpot(name);
  if (!level) return null;
  return <span className="whitespace-nowrap" title={`${name} index, live (${inr(level)})`}>{name} <Px value={level} className="font-semibold" /></span>;
}

/** The indices in the status bar, on every screen. Nothing shows until a price has arrived. */
export default function IndexStrip() {
  return <span className="status-extra flex gap-3">{INDICES.map((i) => <One key={i.name} name={i.name} />)}</span>;
}
