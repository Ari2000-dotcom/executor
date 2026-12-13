// The payoff line of your open option legs at expiry: where they make money, where they lose, and the breakevens.
import { createMemo, createSignal, For, Show } from "solid-js";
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

function Chart(props: { legs: Leg[]; spot?: number }) {
  const [at, setAt] = createSignal<number | null>(null);
  const c = createMemo(() => {
    const legs = props.legs, s = shapeOf(legs);
    const prices = [...new Set([s.from, ...legs.map((l) => l.strike), ...s.breakevens, s.to])].filter((p) => p >= s.from && p <= s.to).sort((a, b) => a - b);
    const values = prices.map((p) => payoffAt(legs, p));
    const top = Math.max(0, ...values), bottom = Math.min(0, ...values), range = top - bottom || 1;
    const x = (p: number) => LEFT + ((p - s.from) / (s.to - s.from)) * (RIGHT - LEFT);
    const y = (v: number) => TOP + ((top - v) / range) * (BOTTOM - TOP);
    const line = prices.map((p, i) => `${x(p).toFixed(1)},${y(values[i]).toFixed(1)}`).join(" ");
    return { s, x, y, line, area: `${x(s.from)},${y(0)} ${line} ${x(s.to)},${y(0)}` };
  });
  const read = () => (at() === null ? null : { price: at()!, value: payoffAt(props.legs, at()!) });

  return (
    <figure class="payoff">
      <figcaption class="num">
        <Show when={read()} fallback="Profit or loss at expiry, by the underlying's price. Point at the chart to read it.">
          At <b>{whole(read()!.price)}</b> you {read()!.value >= 0 ? "make" : "lose"} <b class={`money ${read()!.value >= 0 ? "text-up" : "text-down"}`}>Rs {inr(Math.abs(read()!.value))}</b>
        </Show>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Payoff at expiry" onPointerLeave={() => setAt(null)}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(), s = c().s; const px = ((e.clientX - r.left) / r.width) * W; setAt(s.from + (Math.min(RIGHT, Math.max(LEFT, px)) - LEFT) / (RIGHT - LEFT) * (s.to - s.from)); }}>
        <defs>
          <clipPath id="pay-up"><rect x="0" y="0" width={W} height={c().y(0)} /></clipPath>
          <clipPath id="pay-down"><rect x="0" y={c().y(0)} width={W} height={H - c().y(0)} /></clipPath>
        </defs>
        <For each={["up", "down"]}>
          {(side) => (
            <g clip-path={`url(#pay-${side})`}>
              <polygon points={c().area} fill={`var(--${side})`} opacity="0.14" />
              <polyline points={c().line} fill="none" stroke={`var(--${side})`} stroke-width="2" stroke-linejoin="round" />
            </g>
          )}
        </For>
        <line x1={LEFT} x2={RIGHT} y1={c().y(0)} y2={c().y(0)} stroke="var(--line-strong)" />
        <text x={LEFT + 2} y={c().y(0) - 4} class="payoff-text">0</text>
        <Show when={props.spot && props.spot > c().s.from && props.spot < c().s.to}>
          <g>
            <line x1={c().x(props.spot!)} x2={c().x(props.spot!)} y1={TOP} y2={BOTTOM} stroke="var(--focus)" stroke-width="1.5" />
            <text x={c().x(props.spot!)} y={TOP - 3} text-anchor="middle" class="payoff-text strong">Now {whole(props.spot!)}</text>
          </g>
        </Show>
        <For each={c().s.breakevens}>
          {(b) => (
            <g>
              <circle cx={c().x(b)} cy={c().y(0)} r="4" fill="var(--bright)" stroke="var(--panel)" stroke-width="2" />
              <text x={c().x(b)} y={H - 6} text-anchor="middle" class="payoff-text strong">{whole(b)}</text>
            </g>
          )}
        </For>
        <Show when={read()}>
          <g>
            <line x1={c().x(read()!.price)} x2={c().x(read()!.price)} y1={TOP} y2={BOTTOM} stroke="var(--muted)" stroke-dasharray="3 3" />
            <circle cx={c().x(read()!.price)} cy={c().y(read()!.value)} r="4" fill={`var(--${read()!.value >= 0 ? "up" : "down"})`} stroke="var(--panel)" stroke-width="2" />
          </g>
        </Show>
      </svg>
    </figure>
  );
}

export default function PayoffDialog(props: { positions: Position[]; onClose: () => void }) {
  const groups = createMemo(() => payoffGroups(props.positions));
  const [key, setKey] = createSignal("");
  const g = createMemo(() => groups().find((x) => x.key === key()) ?? groups()[0]);
  const spot = useSpot(() => g()?.key.split("|")[0] ?? "");
  const shape = createMemo(() => (g() ? shapeOf(g()!.legs) : null));
  const rs = (v: number | null) => (v === null ? "Not capped" : `Rs ${inr(v)}`);

  return (
    <Show when={g()} fallback={<Modal title="Payoff at expiry" onClose={props.onClose}><p class="text-[13px] text-muted">No open option positions.</p></Modal>}>
      <Modal title="Payoff at expiry" onClose={props.onClose} width={660}>
        <div class="od">
          <Show when={groups().length > 1}>
            <div class="recents !mt-0" role="group" aria-label="Underlying and expiry">
              <For each={groups().map((x) => x.key)}>{(k) => <button type="button" aria-pressed={k === g()!.key} onClick={() => setKey(k)}>{groups().find((x) => x.key === k)?.label}</button>}</For>
            </div>
          </Show>
          <section class="od-block">
            <dl class="od-figures">
              <div><dt>Most you can make</dt><dd class="num money text-up">{rs(shape()!.maxProfit)}</dd></div>
              <div><dt>Most you can lose</dt><dd class="num money text-down">{rs(shape()!.maxLoss)}</dd></div>
              <div><dt>Breakeven{shape()!.breakevens.length > 1 ? "s" : ""}</dt><dd class="num">{shape()!.breakevens.length ? shape()!.breakevens.map(whole).join(" and ") : "None"}</dd></div>
            </dl>
          </section>
          <Chart legs={g()!.legs} spot={spot()} />
          <section class="od-block">
            <table class="od-table">
              <thead><tr><th>Leg ({g()!.label})</th><th class="r">Qty</th><th class="r">Avg.</th></tr></thead>
              <tbody>
                <For each={g()!.legs}>
                  {(l) => <tr><td class="num">{l.units > 0 ? "Bought" : "Sold"} {l.strike} {l.kind}</td><td class={`num r ${l.units > 0 ? "text-buy" : "text-sell"}`}>{sgn(l.units).replace(".00", "")}</td><td class="num r">{inr(l.avg)}</td></tr>}
                </For>
              </tbody>
            </table>
            <div class="od-note text-muted">Open quantity of this account view, if held to expiry. Before brokerage and taxes; booked profit is not included.</div>
          </section>
        </div>
      </Modal>
    </Show>
  );
}
