// What makes a notification quick to read: side, quantity, contract and price stand out.
import type { ReactNode } from "react";
import { factList, type Facts } from "../notify";
import { contractOf, type Contract } from "../contract";
import { OptionChip } from "./InstrumentCell";

// 1 side · 2 contract · 3 quantity · 4 price
const MARKS = /\b(BUY|SELL|Buy|Sell)\b|\b([A-Z&-]*[A-Z]\d{2}[A-Z0-9.]*(?:CE|PE|FUT)|(?:NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX) \d+ (?:CE|PE)|[A-Z&]{2,}-EQ)\b|((?<=\b(?:BUY|SELL|Buy|Sell|Net|short|long|Position|loss|extra) )[+-]?\d[\d,]*(?![\d,]|\.\d)|[+-]?\b\d[\d,]*(?= (?:units?|lots?)\b))|(₹ ?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*\.\d{2}\b)/g;

/** Underlying, strike, CE or PE, then the expiry date: always in that order. */
export function ContractName({ c, code }: { c: Contract; code: string }) {
  return (
    <span className="ct" title={code}>
      <b>{c.under}</b>
      {c.strike && <b className="num">{c.strike}</b>}
      {c.kind === "FUT" ? <b>FUT</b> : <OptionChip kind={c.kind} />}
      <span className="ct-exp num">{c.expiry}</span>
    </span>
  );
}

/** The same words, with the figures that matter picked out. */
export function Marked({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of text.matchAll(MARKS)) {
    const [word, side, symbol, qty] = m;
    const look = side ? `hl-side ${side.toUpperCase() === "BUY" ? "buy" : "sell"}` : symbol ? "hl-sym" : qty ? "hl-qty num" : "hl-px num";
    const contract = symbol ? contractOf(symbol) : null;
    out.push(text.slice(from, m.index), contract ? <ContractName key={m.index} c={contract} code={word} /> : <span key={m.index} className={look}>{word}</span>);
    from = m.index + word.length;
  }
  out.push(text.slice(from));
  return <>{out}</>;
}

/** The order or position behind a line, field by field. */
export function FactStrip({ facts, short = false }: { facts: Facts; short?: boolean }) {
  const list = factList(facts).filter(([name]) => !short || ["Qty", "Filled", "Net qty", "Price", "Avg. price"].includes(name));
  const side = facts.side?.toUpperCase();
  const c = !short && facts.symbol ? contractOf(facts.symbol) : null;
  return (
    <>
    {c && (
      <div className="note-contract" title={facts.symbol}>
        <span><small>Underlying</small><b>{c.under}</b></span>
        {c.strike && <span><small>Strike price</small><b className="num">{c.strike}</b></span>}
        <span><small>{c.kind === "FUT" ? "Contract" : "Option"}</small><b>{c.kind === "FUT" ? "Future" : <><OptionChip kind={c.kind} /> {c.kind === "CE" ? "Call" : "Put"}</>}</b></span>
        <span className="exp"><small>Expiry date</small><b className="num">{c.expiry}</b></span>
      </div>
    )}
    <div className="note-facts">
      {side && <span className={`side-key ${side === "BUY" ? "buy" : "sell"} self-center`}>{side === "BUY" ? "Buy" : "Sell"}</span>}
      {list.filter(([name]) => !(c && name === "Contract")).map(([name, value]) => (
        <span key={name} className={`note-fact ${name === "Qty" || name === "Net qty" ? "big" : ""}`}>
          <small>{name}</small>
          <b className={`num ${name === "Net qty" ? (value.startsWith("-") ? "text-down" : "text-up") : ""}`}>{value}</b>
        </span>
      ))}
    </div>
    </>
  );
}
