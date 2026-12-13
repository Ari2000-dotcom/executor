// A premium with a tiny Cr (received: you sold) or Dr (paid: you bought) after it, as in a ledger. The mark wears the
// sell or buy colour, never green or red: money received is not yet profit.
import { inr } from "../api";

export default function PremiumFigure(props: { value: number; title?: string }) {
  const received = () => props.value >= 0;
  return (
    <span class="prem money" title={props.title ?? (received() ? "Premium received" : "Premium paid")}>
      <span class="num prem-amount">{inr(Math.abs(props.value))}</span>
      <span class={`prem-way ${received() ? "in" : "out"}`}>{received() ? "Cr" : "Dr"}</span>
    </span>
  );
}
