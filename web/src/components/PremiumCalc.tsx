// On the order ticket: the money of this option order, with the sum written out so it can be checked at a glance.
import { Show } from "solid-js";
import { inr } from "../api";
import { breakeven, limits, type Option } from "../premium";
import { moneyness, useSpot } from "../indices";

const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);

export default function PremiumCalc(props: { under: string; option: Option; price: number; units: number; lots: number; lot: number; accounts: number; selling: boolean; live: boolean }) {
  const spot = useSpot(() => props.under);
  const l = () => limits(props.option, props.price, props.units, props.selling);
  return (
    <section class="premium" aria-label="Premium calculation" title="Before brokerage and taxes. Most you can make or lose is for this one leg held to expiry.">
      <div class="premium-total">
        <span>{props.selling ? "Premium you receive" : "Premium you pay"}</span>
        <b class="num money">Rs {inr(props.price * props.units)}</b>
      </div>
      <div class="premium-sum num">
        {inr(props.price)} {props.live ? "(LTP)" : "(your price)"} × {props.units} qty
        <span>{props.accounts > 1 ? `all ${props.accounts} accounts` : `${props.lots} lot${props.lots > 1 ? "s" : ""} × ${props.lot}`}</span>
      </div>
      <Show when={spot()}><div class="premium-sum num"><span>{props.under} {inr(spot()!)}</span><span>{moneyness(props.option.kind, props.option.strike, spot()!)}</span></div></Show>
      <dl>
        <div><dt>Breakeven</dt><dd class="num">{inr(breakeven(props.option, props.price))}</dd></div>
        <div><dt>Most you can make</dt><dd class="num money text-up">{rs(l().gain)}</dd></div>
        <div><dt>Most you can lose</dt><dd class="num money text-down">{rs(l().loss)}</dd></div>
      </dl>
    </section>
  );
}
