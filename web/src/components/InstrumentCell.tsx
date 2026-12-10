import { nameParts } from "../api";

/** CE or PE in its colour: green for a call, red for a put, as option terminals write them. No box. */
export function OptionChip({ kind }: { kind: "CE" | "PE" }) {
  return <span className={`opt ${kind === "CE" ? "ce" : "pe"}`} title={kind === "CE" ? "Call option" : "Put option"}>{kind}</span>;
}

/** Underlying, strike and CE / PE each keep their own width, so the three read as straight columns down a table. */
export function Name({ row, big }: { row: Parameters<typeof nameParts>[0]; big?: boolean }) {
  const n = nameParts(row);
  const option = n.kind === "CE" || n.kind === "PE";
  const text = `num whitespace-nowrap font-medium ${big ? "text-[20px] text-bright" : "text-text"}`;
  if (!option) return <span className={text}>{n.under}{n.kind && ` ${n.kind}`}</span>;
  return (
    <span className="inline-flex items-baseline">
      <span className={`${text} ${big ? "mr-2" : "min-w-[80px] pr-2"}`}>{n.under}</span>
      <span className={`${text} ${big ? "mr-2" : "mr-2.5 min-w-[5ch] text-right"} !text-bright`}>{n.strike}</span>
      <OptionChip kind={n.kind as "CE" | "PE"} />
    </span>
  );
}

/** A broker's option code, "BANKNIFTY15DEC2657900CE", written to be read: BANKNIFTY 57900 CE · 15 Dec. Anything else stays as it is. */
export function Code({ symbol }: { symbol: string }) {
  const m = /^([A-Z&-]+?)(\d{2})([A-Z]{3})\d{2}(\d+(?:\.\d+)?)(CE|PE)$/.exec(symbol);
  if (!m) return <span className="num font-medium">{symbol}</span>;
  const [, under, day, month, strike, kind] = m;
  return (
    <>
      <Name row={{ _under: under, _strike: +strike, _opt: kind as "CE" | "PE", tradingsymbol: symbol }} />
      <span className="text-[11px] text-muted">{day} {month[0]}{month.slice(1).toLowerCase()}</span>
    </>
  );
}

/** What the Instrument column sorts by: underlying, then strike, then CE before PE. */
export const instrumentKey = (row: Parameters<typeof nameParts>[0]) => {
  const n = nameParts(row);
  return `${n.under} ${n.strike} ${n.kind}`;
};
