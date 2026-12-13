import { Show } from "solid-js";
import { isKite, isKotak, nameParts } from "../api";
import { contractOf } from "../contract";

/** CE or PE in its colour: green for a call, red for a put, as option terminals write them. No box. */
export function OptionChip(props: { kind: "CE" | "PE" }) {
  return <span class={`opt ${props.kind === "CE" ? "ce" : "pe"}`} title={props.kind === "CE" ? "Call option" : "Put option"}>{props.kind}</span>;
}

/** Underlying, strike and CE / PE each keep their own width, so the three read as straight columns down a table. */
export function Name(props: { row: Parameters<typeof nameParts>[0]; big?: boolean }) {
  const n = () => nameParts(props.row);
  const option = () => n().kind === "CE" || n().kind === "PE";
  const text = () => `num whitespace-nowrap font-medium ${props.big ? "text-[20px] text-bright" : "text-text"}`;
  return (
    <Show when={option()} fallback={<span class={text()}>{n().under}{n().kind && ` ${n().kind}`}</span>}>
      <span class="inline-flex items-baseline">
        <span class={`${text()} ${props.big ? "mr-2" : "min-w-[80px] pr-2"}`}>{n().under}</span>
        <span class={`${text()} ${props.big ? "mr-2" : "mr-2.5 min-w-[5ch] text-right"} !text-bright`}>{n().strike}</span>
        <OptionChip kind={n().kind as "CE" | "PE"} />
      </span>
    </Show>
  );
}

/** A broker's option code, "BANKNIFTY15DEC2657900CE", written to be read: BANKNIFTY 57900 CE · 15 Dec. Anything else stays as it is. */
export function Code(props: { symbol: string }) {
  if (isKite || isKotak) {
    const c = () => contractOf(props.symbol);
    return (
      <Show when={c()} fallback={<span class="num font-medium">{props.symbol}</span>}>
        <Name row={{ _under: c()!.under, _strike: +c()!.strike, _opt: c()!.kind, tradingsymbol: props.symbol }} />
        <span class="text-[11px] text-muted">{c()!.expiry}</span>
      </Show>
    );
  }
  const m = () => /^([A-Z&-]+?)(\d{2})([A-Z]{3})\d{2}(\d+(?:\.\d+)?)(CE|PE)$/.exec(props.symbol);
  return (
    <Show when={m()} fallback={<span class="num font-medium">{props.symbol}</span>}>
      <Name row={{ _under: m()![1], _strike: +m()![4], _opt: m()![5] as "CE" | "PE", tradingsymbol: props.symbol }} />
      <span class="text-[11px] text-muted">{m()![2]} {m()![3][0]}{m()![3].slice(1).toLowerCase()}</span>
    </Show>
  );
}

/** What the Instrument column sorts by: underlying, then strike, then CE before PE. */
export const instrumentKey = (row: Parameters<typeof nameParts>[0]) => {
  const n = nameParts(row);
  return `${n.under} ${n.strike} ${n.kind}`;
};
