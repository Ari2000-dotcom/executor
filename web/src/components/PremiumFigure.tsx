// A premium with a tiny Cr (received: you sold) or Dr (paid: you bought) after it, as in a ledger. The mark wears the
// sell or buy colour, never green or red: money received is not yet profit.
import { inr } from "../api";

export default function PremiumFigure({ value, title }: { value: number; title?: string }) {
  const received = value >= 0;
  return (
    <span className="prem money" title={title ?? (received ? "Premium received" : "Premium paid")}>
      <span className="num prem-amount">{inr(Math.abs(value))}</span>
      <span className={`prem-way ${received ? "in" : "out"}`}>{received ? "Cr" : "Dr"}</span>
    </span>
  );
}
