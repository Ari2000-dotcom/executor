// The MTM figure in the top bar. Click it for how the day has gone and to set a loss limit and a target.
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { inr, sgn, type Position } from "../api";
import { useApp } from "../store";
import { record, setLimit, useDay, type Crossed, type Day } from "../day";
import { useTickVersion } from "../ticks";
import { clockOf } from "../notify";
import { useEscape, useOutside } from "../overlay";
import { setGuards, useGuards } from "../guards";
import { typed } from "../ext";
import MtmFigure from "./Mtm";
import { livePnl } from "./PositionsTable";

const mtmOf = (positions: Position[]) => positions.reduce((s, p) => s + livePnl(p), 0);
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-text");
const digits = (el: HTMLInputElement) => typed(el, el.value.replace(/\D/g, ""));

/** The line of the day, with zero marked: above it is profit. */
function Spark(props: { points: [number, number][]; now: number }) {
  const shape = createMemo(() => {
    const values = [...props.points.map((p) => p[1]), props.now];
    const top = Math.max(0, ...values), bottom = Math.min(0, ...values), range = top - bottom || 1;
    const y = (v: number) => 4 + ((top - v) / range) * 62;
    const line = values.map((v, i) => `${((i / Math.max(1, values.length - 1)) * 300).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return { line, zero: y(0) };
  });
  return (
    <svg viewBox="0 0 300 70" preserveAspectRatio="none" class="money h-[70px] w-full" role="img" aria-label="MTM through the day">
      <line x1="0" x2="300" y1={shape().zero} y2={shape().zero} stroke="var(--line-strong)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" />
      <polyline points={shape().line} fill="none" stroke={props.now >= 0 ? "var(--up)" : "var(--down)"} stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

function Limit(props: { which: Crossed; label: string; value: number | null; fired: boolean }) {
  const [text, setText] = createSignal(props.value ? String(props.value) : "");
  const amount = () => (Number(text()) > 0 ? Number(text()) : null);
  return (
    <form class="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); setLimit(props.which, amount()); }}>
      <label class="min-w-0 flex-1 text-[12px]" for={`limit-${props.which}`}>{props.label}{props.fired && <span class="ml-2 font-semibold text-warn-ink">reached</span>}</label>
      <input id={`limit-${props.which}`} class="input num !h-[28px] !w-[100px] text-right" inputmode="numeric" placeholder="Rs" value={text()} onInput={(e) => setText(digits(e.currentTarget))} />
      <button type="submit" class="btn-ghost btn-sm w-[58px]" disabled={amount() === props.value}>{amount() === null && props.value ? "Remove" : "Set"}</button>
    </form>
  );
}

/** Limits that stop a new order before it is sent. */
function Guard() {
  const g = useGuards();
  const [text, setText] = createSignal(g().maxLots ? String(g().maxLots) : "");
  const amount = () => (Number(text()) > 0 ? Number(text()) : null);
  return (
    <div class="space-y-1.5 border-t border-line px-3 py-2" aria-label="Order guards" title="Checked in this browser, on the order ticket and the basket. Exit, stop loss and cancel are never blocked.">
      <form class="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); setGuards({ maxLots: amount() }); }}>
        <label class="min-w-0 flex-1 text-[12px]" for="guard-lots">Block orders above (lots)</label>
        <input id="guard-lots" class="input num !h-[28px] !w-[100px] text-right" inputmode="numeric" placeholder="Lots" value={text()} onInput={(e) => setText(digits(e.currentTarget))} />
        <button type="submit" class="btn-ghost btn-sm w-[58px]" disabled={amount() === g().maxLots}>{amount() === null && g().maxLots ? "Remove" : "Set"}</button>
      </form>
      <label class="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={g().lock} onChange={(e) => setGuards({ lock: e.currentTarget.checked })} />Stop new orders once the loss limit is reached
      </label>
    </div>
  );
}

function Body(props: { d: Day; now: number }) {
  const high = () => Math.max(props.d.points.length ? props.d.high : props.now, props.now);
  const low = () => Math.min(props.d.points.length ? props.d.low : props.now, props.now);
  const figures: [string, () => number][] = [["Now", () => props.now], ["High", high], ["Low", low], ["From high", () => props.now - high()]];
  return (
    <>
      <dl class="side-figures two">
        <For each={figures}>{([name, v]) => <div><dt>{name}</dt><dd class={`num money !text-[13px] ${tone(v())}`}>{sgn(v())}</dd></div>}</For>
      </dl>
      <div class="px-3 pt-2"><Spark points={props.d.points} now={props.now} /></div>
      <div class="px-3 pb-2 text-[11px] text-muted">{props.d.points.length ? `Since ${clockOf(props.d.points[0][0])} IST` : "Starting now"} · this account, while Executor is open</div>
      <div class="space-y-1.5 border-t border-line px-3 py-2">
        <Limit which="loss" label="Warn at a day loss of" value={props.d.loss} fired={props.d.lossFired} />
        <Limit which="target" label="Warn at a day profit of" value={props.d.target} fired={props.d.targetFired} />
        <div class="text-[11px] text-muted">A warning only. Nothing is closed for you.</div>
      </div>
      <Guard />
    </>
  );
}

export default function DayPanel(props: { positions: Position[] }) {
  const app = useApp();
  const ticks = useTickVersion();
  const d = useDay();
  const [open, setOpen] = createSignal(false);
  let box!: HTMLDivElement;
  const now = createMemo(() => { ticks(); return mtmOf(props.positions); });

  // looked at every two seconds from the latest book and prices
  const look = () => {
    if (!props.positions.length) return;
    const value = mtmOf(props.positions);
    for (const which of record(value)) {
      app.notify({
        level: which === "loss" ? "error" : "warn", cat: "risk",
        title: which === "loss" ? "Day loss limit reached" : "Day profit target reached",
        message: `Day MTM is ${sgn(value)}. Nothing was closed.`,
      }, true);
    }
  };
  createEffect(() => {
    queueMicrotask(look);
    const t = window.setInterval(look, 2000);
    onCleanup(() => clearInterval(t));
  });

  useOutside(open, () => [box], () => setOpen(false));
  useEscape(() => setOpen(false), open);

  return (
    <div class="relative flex items-center" ref={box}>
      <button type="button" class={`day-chip ${d().lossFired ? "hit" : ""}`} aria-label="Day profit and loss" aria-expanded={open()} onClick={() => setOpen((o) => !o)}
        title={open() ? undefined : d().loss ? `Warns at a loss of Rs ${inr(d().loss!)}` : "Click for the day's high, low and loss limit"}>
        <MtmFigure value={now()} />
      </button>
      <Show when={open()}>
        <div class="pop panel absolute right-0 top-full z-40 mt-1 w-[340px] max-w-[92vw] overflow-hidden whitespace-normal !border-line-strong text-text shadow-pop">
          <Body d={d()} now={now()} />
        </div>
      </Show>
    </div>
  );
}
