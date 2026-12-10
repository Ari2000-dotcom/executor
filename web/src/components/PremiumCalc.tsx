// On the order ticket: the money of this option order, with the sum written out so it can be checked at a glance.
import { inr } from "../api";
import { breakeven, limits, type Option } from "../premium";
import { moneyness, useSpot } from "../indices";

const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);

export default function PremiumCalc({ under, option, price, units, lots, lot, accounts, selling, live }: {
  under: string; option: Option; price: number; units: number; lots: number; lot: number; accounts: number; selling: boolean; live: boolean;
}) {
  const total = price * units;
  const spot = useSpot(under);
  const { gain, loss } = limits(option, price, units, selling);
  return (
    <section className="premium" aria-label="Premium calculation" title="Before brokerage and taxes. Most you can make or lose is for this one leg held to expiry.">
      <div className="premium-total">
        <span>{selling ? "Premium you receive" : "Premium you pay"}</span>
        <b className="num money">Rs {inr(total)}</b>
      </div>
      <div className="premium-sum num">
        {inr(price)} {live ? "(LTP)" : "(your price)"} × {units} qty
        <span>{accounts > 1 ? `all ${accounts} accounts` : `${lots} lot${lots > 1 ? "s" : ""} × ${lot}`}</span>
      </div>
      {!!spot && <div className="premium-sum num"><span>{under} {inr(spot)}</span><span>{moneyness(option.kind, option.strike, spot)}</span></div>}
      <dl>
        <div><dt>Breakeven</dt><dd className="num">{inr(breakeven(option, price))}</dd></div>
        <div><dt>Most you can make</dt><dd className="num money text-up">{rs(gain)}</dd></div>
        <div><dt>Most you can lose</dt><dd className="num money text-down">{rs(loss)}</dd></div>
      </dl>
    </section>
  );
}
