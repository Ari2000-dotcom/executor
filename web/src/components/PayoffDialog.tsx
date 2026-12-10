// The payoff line of your open option legs at expiry: where they make money, where they lose, and the breakevens.
import { useState } from "react";
import { expiryShort, inr, sgn, type Position } from "../api";
import { optionOf } from "../premium";
import { payoffAt, shapeOf, type Leg } from "../payoff";
import { Modal } from "./ui";
import { useSpot } from "../indices";

type Group = { key: string; label: string; legs: (Leg & { id: string })[] };

export function payoffGroups(positions: Position[]): Group[] {
  const groups = new Map<string, Group>();
  for (const p of positions) {
    const o = p.open && p.avg ? optionOf(p.symbol, p._strike) : null;
    if (!o) continue;
    const key = `${p._under}|${p._expiry ?? ""}`;
    const g = groups.get(key) ?? { key, label: `${p._under} · ${expiryShort(p._expiry)}`, legs: [] };
    g.legs.push({ ...o, units: p.net, avg: p.avg, id: `${p._acct?.id ?? ""}${p.key}` });
    groups.set(key, g);
  }
  return [...groups.values()];
}

const W = 600, H = 220, LEFT = 4, RIGHT = 596, TOP = 14, BOTTOM = 196;
const whole = (v: number) => Math.round(v).toLocaleString("en-IN");

function Chart({ legs, spot }: { legs: Leg[]; spot?: number }) {
  const s = shapeOf(legs);
  const [at, setAt] = useState<number | null>(null);
  const prices = [...new Set([s.from, ...legs.map((l) => l.strike), ...s.breakevens, s.to])].filter((p) => p >= s.from && p <= s.to).sort((a, b) => a - b);
  const values = prices.map((p) => payoffAt(legs, p));
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values), range = top - bottom || 1;
  const x = (p: number) => LEFT + ((p - s.from) / (s.to - s.from)) * (RIGHT - LEFT);
  const y = (v: number) => TOP + ((top - v) / range) * (BOTTOM - TOP);
  const line = prices.map((p, i) => `${x(p).toFixed(1)},${y(values[i]).toFixed(1)}`).join(" ");
  const area = `${x(s.from)},${y(0)} ${line} ${x(s.to)},${y(0)}`;
  const read = at === null ? null : { price: at, value: payoffAt(legs, at) };

  return (
    <figure className="payoff">
      <figcaption className="num">
        {read ? <>At <b>{whole(read.price)}</b> you {read.value >= 0 ? "make" : "lose"} <b className={`money ${read.value >= 0 ? "text-up" : "text-down"}`}>Rs {inr(Math.abs(read.value))}</b></>
          : "Profit or loss at expiry, by the underlying's price. Point at the chart to read it."}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Payoff at expiry" onPointerLeave={() => setAt(null)}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setAt(s.from + (Math.min(RIGHT, Math.max(LEFT, px)) - LEFT) / (RIGHT - LEFT) * (s.to - s.from)); }}>
        <defs>
          <clipPath id="pay-up"><rect x="0" y="0" width={W} height={y(0)} /></clipPath>
          <clipPath id="pay-down"><rect x="0" y={y(0)} width={W} height={H - y(0)} /></clipPath>
        </defs>
        {(["up", "down"] as const).map((side) => (
          <g key={side} clipPath={`url(#pay-${side})`}>
            <polygon points={area} fill={`var(--${side})`} opacity="0.14" />
            <polyline points={line} fill="none" stroke={`var(--${side})`} strokeWidth="2" strokeLinejoin="round" />
          </g>
        ))}
        <line x1={LEFT} x2={RIGHT} y1={y(0)} y2={y(0)} stroke="var(--line-strong)" />
        <text x={LEFT + 2} y={y(0) - 4} className="payoff-text">0</text>
        {!!spot && spot > s.from && spot < s.to && (
          <g>
            <line x1={x(spot)} x2={x(spot)} y1={TOP} y2={BOTTOM} stroke="var(--focus)" strokeWidth="1.5" />
            <text x={x(spot)} y={TOP - 3} textAnchor="middle" className="payoff-text strong">Now {whole(spot)}</text>
          </g>
        )}
        {s.breakevens.map((b) => (
          <g key={b}>
            <circle cx={x(b)} cy={y(0)} r="4" fill="var(--bright)" stroke="var(--panel)" strokeWidth="2" />
            <text x={x(b)} y={H - 6} textAnchor="middle" className="payoff-text strong">{whole(b)}</text>
          </g>
        ))}
        {read && (
          <g>
            <line x1={x(read.price)} x2={x(read.price)} y1={TOP} y2={BOTTOM} stroke="var(--muted)" strokeDasharray="3 3" />
            <circle cx={x(read.price)} cy={y(read.value)} r="4" fill={`var(--${read.value >= 0 ? "up" : "down"})`} stroke="var(--panel)" strokeWidth="2" />
          </g>
        )}
      </svg>
    </figure>
  );
}

export default function PayoffDialog({ positions, onClose }: { positions: Position[]; onClose: () => void }) {
  const groups = payoffGroups(positions);
  const [key, setKey] = useState("");
  const g = groups.find((x) => x.key === key) ?? groups[0];
  const spot = useSpot(g?.key.split("|")[0] ?? "");
  if (!g) return <Modal title="Payoff at expiry" onClose={onClose}><p className="text-[13px] text-muted">No open option positions.</p></Modal>;
  const s = shapeOf(g.legs);
  const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);

  return (
    <Modal title="Payoff at expiry" onClose={onClose} width={660}>
      <div className="od">
        {groups.length > 1 && (
          <div className="recents !mt-0" role="group" aria-label="Underlying and expiry">
            {groups.map((x) => <button key={x.key} type="button" aria-pressed={x.key === g.key} onClick={() => setKey(x.key)}>{x.label}</button>)}
          </div>
        )}
        <section className="od-block">
          <dl className="od-figures">
            <div><dt>Most you can make</dt><dd className="num money text-up">{rs(s.maxProfit)}</dd></div>
            <div><dt>Most you can lose</dt><dd className="num money text-down">{rs(s.maxLoss)}</dd></div>
            <div><dt>Breakeven{s.breakevens.length > 1 ? "s" : ""}</dt><dd className="num">{s.breakevens.length ? s.breakevens.map(whole).join(" and ") : "None"}</dd></div>
          </dl>
        </section>
        <Chart key={g.key} legs={g.legs} spot={spot} />
        <section className="od-block">
          <table className="od-table">
            <thead><tr><th>Leg ({g.label})</th><th className="r">Qty</th><th className="r">Avg.</th></tr></thead>
            <tbody>
              {g.legs.map((l) => (
                <tr key={l.id}><td className="num">{l.units > 0 ? "Bought" : "Sold"} {l.strike} {l.kind}</td><td className={`num r ${l.units > 0 ? "text-buy" : "text-sell"}`}>{sgn(l.units).replace(".00", "")}</td><td className="num r">{inr(l.avg)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="od-note text-muted">Open quantity of this account view, if held to expiry. Before brokerage and taxes; booked profit is not included.</div>
        </section>
      </div>
    </Modal>
  );
}
