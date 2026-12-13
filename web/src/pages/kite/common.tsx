// Pieces shared by the Zerodha panels.
import { createSignal, For, Show, type JSX } from "solid-js";
import { api, asError, inr, type ApiError, type Instr } from "../../api";
import { Empty, ErrorBox } from "../../components/ui";

export const SELECT = "input !h-[30px] w-full cursor-pointer";
export const INPUT = "input !h-[30px] w-full";

export function Field(props: { label: string; class?: string; children: JSX.Element }) {
  return <label class={`block min-w-0 ${props.class ?? ""}`}><span class="label">{props.label}</span>{props.children}</label>;
}

export function Choose(props: { value: string; onChange: (v: string) => void; options: readonly (readonly [string, string])[]; label?: string }) {
  return (
    <select class={SELECT} aria-label={props.label} value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)}>
      <For each={props.options}>{([v, l]) => <option value={v} selected={props.value === v}>{l}</option>}</For>
    </select>
  );
}

/** A request that is running, and what went wrong with the last one. */
export function useAsk() {
  const [busy, setBusy] = createSignal(false);
  const [err, setErr] = createSignal<ApiError | null>(null);
  const ask = async (f: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await f(); } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return { busy, err, ask, Problem: () => <ErrorBox error={err()} /> };
}

export const text = (v: unknown) => (v === null || v === undefined || v === "" ? "-" : typeof v === "number" ? (Number.isInteger(v) ? String(v) : inr(v)) : typeof v === "object" ? JSON.stringify(v) : String(v));

export type Column = [string, (row: any) => JSX.Element];
/** A plain table of whatever Kite sent. */
export function Table(props: { rows: any[]; cols: Column[]; empty: string }) {
  return (
    <Show when={props.rows.length} fallback={<Empty>{props.empty}</Empty>}>
      <div class="max-h-[420px] overflow-auto">
        <table class="od-table w-full">
          <thead><tr><For each={props.cols}>{(c) => <th>{c[0]}</th>}</For></tr></thead>
          <tbody><For each={props.rows}>{(r) => <tr><For each={props.cols}>{(c) => <td class="num">{c[1](r)}</td>}</For></tr>}</For></tbody>
        </table>
      </div>
    </Show>
  );
}
export const column = (label: string, key: string): Column => [label, (r) => text(r[key])];

/** Search Zerodha's instrument list and pick one. */
export function Picker(props: { picked: Instr | null; onPick: (i: Instr | null) => void; label?: string }) {
  const [q, setQ] = createSignal("");
  const [hits, setHits] = createSignal<Instr[]>([]);
  let timer = 0;
  const type = (v: string) => {
    setQ(v); props.onPick(null); clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (v.trim().length < 2) return setHits([]);
      try { setHits((await api.search(v.trim())).slice(0, 12)); } catch { setHits([]); }
    }, 200);
  };
  return (
    <div class="relative min-w-0">
      <span class="label">{props.label ?? "Instrument"}</span>
      <input class={INPUT} value={props.picked ? `${props.picked.symbol} · ${props.picked.exchange}` : q()} placeholder="Search, for example INFY" aria-label={props.label ?? "Instrument"}
        onFocus={(e) => e.currentTarget.select()} onInput={(e) => type(e.currentTarget.value)} />
      <Show when={!props.picked && hits().length}>
        <div class="panel absolute left-0 right-0 top-full z-20 mt-1 max-h-[220px] overflow-y-auto !border-line-strong shadow-pop">
          <For each={hits()}>
            {(i) => <button type="button" class="block w-full px-3 py-1 text-left text-[13px] hover:bg-hover" onClick={() => { props.onPick(i); setHits([]); setQ(""); }}>{i.symbol} <span class="text-xs text-muted">{i.exchange} {i.expiry}</span></button>}
          </For>
        </div>
      </Show>
    </div>
  );
}
