// What makes a notification quick to read: side, quantity, contract and price stand out.
import { createMemo, For, Show, type JSX } from "solid-js";
import { factList, type Facts } from "../notify";
import { contractOf, type Contract } from "../contract";
import { OptionChip } from "./InstrumentCell";

// 1 side · 2 contract · 3 quantity · 4 price
const MARKS = /\b(BUY|SELL|Buy|Sell)\b|\b([A-Z&-]*[A-Z]\d{2}[A-Z0-9.]*(?:CE|PE|FUT)|(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX) \d+ (?:CE|PE)|[A-Z&]{2,}-EQ)\b|((?<=\b(?:BUY|SELL|Buy|Sell|Net|short|long|Position|loss|extra) )[+-]?\d[\d,]*(?![\d,]|\.\d)|[+-]?\b\d[\d,]*(?= (?:units?|lots?)\b))|(₹ ?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*\.\d{2}\b)/g;

/** Underlying, strike, CE or PE, then the expiry date: always in that order. */
export function ContractName(props: { c: Contract; code: string }) {
  return (
    <span class="ct" title={props.code}>
      <b>{props.c.under}</b>
      {props.c.strike && <b class="num">{props.c.strike}</b>}
      {props.c.kind === "FUT" ? <b>FUT</b> : <OptionChip kind={props.c.kind} />}
      <span class="ct-exp num">{props.c.expiry}</span>
    </span>
  );
}

/** A broker's code written out as a contract, or left as it is. */
export function Symbol(props: { code: string; plain?: boolean }) {
  const c = createMemo(() => contractOf(props.code));
  return <Show when={c()} fallback={props.plain ? <>{props.code}</> : <b>{props.code}</b>}><ContractName c={c()!} code={props.code} /></Show>;
}

function marked(text: string): JSX.Element[] {
  const out: JSX.Element[] = [];
  let from = 0;
  for (const m of text.matchAll(MARKS)) {
    const [word, side, symbol, qty] = m;
    const look = side ? `hl-side ${side.toUpperCase() === "BUY" ? "buy" : "sell"}` : symbol ? "hl-sym" : qty ? "hl-qty num" : "hl-px num";
    const contract = symbol ? contractOf(symbol) : null;
    out.push(text.slice(from, m.index), contract ? <ContractName c={contract} code={word} /> : <span class={look}>{word}</span>);
    from = m.index + word.length;
  }
  out.push(text.slice(from));
  return out;
}

/** The same words, with the figures that matter picked out. */
export function Marked(props: { text: string }) {
  const out = createMemo(() => marked(props.text));
  return <>{out()}</>;
}

/** The order or position behind a line, field by field. */
export function FactStrip(props: { facts: Facts; short?: boolean }) {
  const list = () => factList(props.facts).filter(([name]) => !props.short || ["Qty", "Filled", "Net qty", "Price", "Avg. price"].includes(name));
  const side = () => props.facts.side?.toUpperCase();
  const c = createMemo(() => (!props.short && props.facts.symbol ? contractOf(props.facts.symbol) : null));
  return (
    <>
      <Show when={c()}>
        <div class="note-contract" title={props.facts.symbol}>
          <span><small>Underlying</small><b>{c()!.under}</b></span>
          {c()!.strike && <span><small>Strike price</small><b class="num">{c()!.strike}</b></span>}
          <span><small>{c()!.kind === "FUT" ? "Contract" : "Option"}</small><b>{c()!.kind === "FUT" ? "Future" : <><OptionChip kind={c()!.kind as "CE" | "PE"} /> {c()!.kind === "CE" ? "Call" : "Put"}</>}</b></span>
          <span class="exp"><small>Expiry date</small><b class="num">{c()!.expiry}</b></span>
        </div>
      </Show>
      <div class="note-facts">
        {side() && <span class={`side-key ${side() === "BUY" ? "buy" : "sell"} self-center`}>{side() === "BUY" ? "Buy" : "Sell"}</span>}
        <For each={list().filter(([name]) => !(c() && name === "Contract"))}>
          {([name, value]) => (
            <span class={`note-fact ${name === "Qty" || name === "Net qty" ? "big" : ""}`}>
              <small>{name}</small>
              <b class={`num ${name === "Net qty" ? (value.startsWith("-") ? "text-down" : "text-up") : ""}`}>{value}</b>
            </span>
          )}
        </For>
      </div>
    </>
  );
}
