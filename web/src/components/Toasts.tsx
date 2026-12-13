// The pop-up for a new notification. They stack in the corner; good news leaves by itself.
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import ArrowRight from "lucide-solid/icons/arrow-right";
import X from "lucide-solid/icons/x";
import LevelIcon from "./LevelIcon";
import { ContractName, Marked } from "./NoteDetail";
import { contractOf } from "../contract";
import { LEVEL_WORD, clockOf, type Entry, type Facts } from "../notify";

export const OPEN_LOG = "ex-open-log";
const STAYS_FOR = 6500;
const MOST_SHOWN = 4;

type Toast = { key: number; e: Entry };
const [toasts, setToasts] = createSignal<Toast[]>([]);
let next = 0;

/** Problems stay until closed; good news leaves by itself. Everything is also in the log. */
export function popUp(e: Entry) { setToasts((t) => [...t, { key: ++next, e }].slice(-MOST_SHOWN)); }
export const clearPopUps = () => { setToasts([]); };
const close = (key: number) => setToasts((t) => t.filter((x) => x.key !== key));
const sticks = (e: Entry) => e.level === "error" || e.level === "warn";

/** The contract on its own line, then side, quantity and price as large figures. */
function Ticket(props: { f: Facts }) {
  const c = createMemo(() => (props.f.symbol ? contractOf(props.f.symbol) : null));
  const side = () => props.f.side?.toUpperCase();
  const figures = () => [
    ["Qty", props.f.qty],
    ["Net qty", props.f.net],
    ["Filled", props.f.filled],
    props.f.avg ? ["Avg. price", props.f.avg] : ["Price", props.f.price],
    ["Trigger", props.f.trigger],
  ].filter((x): x is [string, string] => !!x[1]);
  return (
    <div class="pu-ticket">
      <div class="pu-contract">
        {side() && <span class={`side-key ${side() === "BUY" ? "buy" : "sell"}`}>{side() === "BUY" ? "Buy" : "Sell"}</span>}
        <Show when={c()} fallback={props.f.symbol && <b>{props.f.symbol}</b>}><ContractName c={c()!} code={props.f.symbol!} /></Show>
      </div>
      <Show when={figures().length}>
        <div class="pu-figures">
          <For each={figures()}>{([name, value]) => <span><small>{name}</small><b class={`num ${name === "Net qty" ? (value.startsWith("-") ? "text-down" : "text-up") : ""}`}>{value}</b></span>}</For>
        </div>
      </Show>
    </div>
  );
}

function Card(props: { e: Entry; close: () => void }) {
  const e = props.e; // a pop-up never changes once shown
  // the ticket already says which order it is, so the line that repeats it is left out
  const message = e.facts?.symbol ? e.message?.split("\n").filter((l) => !l.includes(e.facts!.symbol!)).join("\n") : e.message;
  const title = e.facts?.symbol ? e.title.replace(/^(Order [a-z]+): (BUY|SELL) .*$/, "$1") : e.title;
  // the clock stops while the pointer is on the pop-up
  let timer = 0, left = STAYS_FOR, since = 0;
  const run = () => { if (sticks(e)) return; since = Date.now(); timer = window.setTimeout(props.close, left); };
  const hold = () => { if (sticks(e)) return; window.clearTimeout(timer); left -= Date.now() - since; };
  run();
  onCleanup(() => window.clearTimeout(timer));
  return (
    <div class={`pu lv-${e.level}`} role={e.level === "error" ? "alert" : "status"} onMouseEnter={hold} onMouseLeave={run}>
      <div class="pu-head">
        <span class="pu-badge"><LevelIcon level={e.level} size={17} /></span>
        <div class="min-w-0 flex-1">
          <div class="pu-title"><Marked text={title} /></div>
          <div class="pu-sub"><span class="pu-word">{LEVEL_WORD[e.level]}</span><span class="num">{clockOf(e.at)} IST</span>{e.account && <span class="truncate">{e.account}</span>}</div>
        </div>
        <button type="button" onClick={() => props.close()} aria-label="Close" class="pu-close"><X size={14} /></button>
      </div>
      {e.facts && <Ticket f={e.facts} />}
      {message && <div class="pu-text line-clamp-4 whitespace-pre-line"><Marked text={message} /></div>}
      {e.hint && <div class="pu-hint"><ArrowRight size={13} />{e.hint}</div>}
      <div class="pu-foot">
        <span class="min-w-0 flex-1 truncate">{e.broker ? `The broker said: ${e.broker}` : ""}</span>
        <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_LOG))}>Open log</button>
      </div>
      {!sticks(e) && <span class="pu-timer" style={{ "animation-duration": `${STAYS_FOR}ms` }} aria-hidden="true" />}
    </div>
  );
}

export default function Toasts() {
  return (
    <div class="toaster" aria-live="polite">
      <For each={toasts()}>{(t) => <div class="toast-item"><Card e={t.e} close={() => close(t.key)} /></div>}</For>
    </div>
  );
}
