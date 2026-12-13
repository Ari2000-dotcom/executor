// The option chain of one underlying and expiry, with the quantity you hold written on its strikes: bought or sold.
// It is read from the same book as everything else, so a stop loss that fills takes its position off the chain.
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import Briefcase from "lucide-solid/icons/briefcase";
import { api, inr, units, type Instr, type Position } from "../api";
import { createQuery } from "../query";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useShown } from "../screen";
import { getLtp, useLtp, useTickVersion } from "../ticks";
import { want } from "../watch";
import { INDICES, useSpot } from "../indices";
import { payoffAt, shapeOf, type Leg } from "../payoff";
import PositionsTable from "../components/PositionsTable";
import { setChainContext } from "../chainContext";

const rupees = (v: number) => `${v > 0 ? "+" : ""}${inr(Math.round(v))}`;
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-muted");
const worth = (p: Position) => p.base + p.net * (getLtp(p.exchange, p.token) ?? p.ltp) * (p.mult ?? 1);

/** The part of an option's price that is not intrinsic value: what time will take away. */
const timeValue = (kind: "CE" | "PE", strike: number, price: number, at: number) => Math.max(0, price - Math.max(0, kind === "CE" ? at - strike : strike - at));
/** units of time value still to come to you (sold), or still to be lost (bought, so negative) */
const toEat = (p: Position, at: number | undefined) => {
  const price = getLtp(p.exchange, p.token) ?? p.ltp;
  return at === undefined || !price || (p._opt !== "CE" && p._opt !== "PE") ? null : -p.net * (p.mult ?? 1) * timeValue(p._opt, p._strike ?? 0, price, at);
};
/** What you hold on one side of a strike: the quantity, bought as plus and sold as minus. Nothing else. */
function Held(props: { p: Position }) {
  return (
    <div class="flex justify-center py-px" title={`${props.p.net > 0 ? "Bought" : "Sold"} at an average of ${inr(props.p.avg)}`}>
      <span class={`num whitespace-nowrap rounded-[3px] px-1.5 text-[11px] font-semibold leading-[17px] text-white ${props.p.net > 0 ? "bg-buy-fill" : "bg-sell-fill"}`}>{props.p.net > 0 ? "B +" : "S "}{units(props.p.net)}</span>
    </div>
  );
}

/** A box to type a name in or pick it from the list below, which narrows as you type. */
function Underlying(props: { value: string; names: string[]; onPick: (name: string) => void }) {
  const [text, setText] = createSignal<string | null>(null);
  const [mark, setMark] = createSignal(0);
  let box!: HTMLInputElement, list: HTMLUListElement | undefined;
  // names that start with what is typed come before names that only contain it
  const found = createMemo(() => {
    const q = (text() ?? "").trim().toUpperCase();
    if (!q) return props.names;
    return [...props.names.filter((n) => n.startsWith(q)), ...props.names.filter((n) => !n.startsWith(q) && n.includes(q))];
  });
  const open = () => text() !== null;
  const pick = (name?: string) => { if (name) props.onPick(name); setText(null); box.blur(); };
  const move = (by: number) => {
    setMark((m) => Math.max(0, Math.min(found().length - 1, m + by)));
    list?.children[mark()]?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div class="relative">
      <input ref={box} class="field !h-7 !w-44 uppercase" role="combobox" aria-label="Underlying" aria-expanded={open()} autocomplete="off" spellcheck={false}
        placeholder={props.value} value={text() ?? props.value}
        onFocus={() => { setText(""); setMark(0); }}
        onBlur={() => setText(null)}
        onInput={(e) => { setText(e.currentTarget.value); setMark(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
          else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
          else if (e.key === "Enter") { e.preventDefault(); pick(found()[mark()]); }
          else if (e.key === "Escape") pick();
        }} />
      <Show when={open()}>
        <ul ref={list} class="panel absolute left-0 top-8 z-30 max-h-72 w-52 overflow-auto py-1 shadow-lg" role="listbox">
          <For each={found()} fallback={<li class="px-3 py-1 text-[12px] text-muted">No underlying by that name.</li>}>
            {(n, i) => <li role="option" aria-selected={i() === mark()} class={`cursor-pointer px-3 py-1 text-[12px] ${i() === mark() ? "bg-raised text-bright" : "text-text"}`}
              // before the box loses focus and closes the list
              onMouseDown={(e) => { e.preventDefault(); pick(n); }} onMouseEnter={() => setMark(i())}>{n}</li>}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/** One strike: both sides, their time value, and what put-call parity says the underlying is worth there. */
function Strike(props: {
  k: number; ce?: Instr; pe?: Instr; calls: Position[]; puts: Position[]; middle: boolean;
  /** what intrinsic value is measured from, and the forward the middle strike implies */
  at?: number; forward?: number; ending: number | null;
}) {
  const call = useLtp(() => props.ce?.exchange, () => props.ce?.token);
  const put = useLtp(() => props.pe?.exchange, () => props.pe?.token);
  const value = (kind: "CE" | "PE", price?: number) => (price === undefined || props.at === undefined ? "-" : inr(timeValue(kind, props.k, price, props.at)));
  const synthetic = () => (call() === undefined || put() === undefined ? undefined : props.k + call()! - put()!);
  return (
    <tr class={`border-b border-line last:border-0 ${props.middle ? "bg-raised" : ""}`}>
      <td class={`num money px-2 text-right ${props.ending === null ? "text-muted" : tone(props.ending)}`}>{props.ending === null ? "-" : rupees(props.ending)}</td>
      <td class="px-1"><For each={props.calls}>{(p) => <Held p={p} />}</For></td>
      <td class="num px-2 text-right text-muted">{value("CE", call())}</td>
      <td class="num px-2 text-right text-[13px]">{call() === undefined ? "-" : inr(call()!)}</td>
      <td class={`num border-x border-line bg-raised px-2 text-center text-[13px] font-semibold ${props.calls.length || props.puts.length ? "text-bright" : "text-muted"}`}>{props.k.toLocaleString("en-IN")}</td>
      <td class="num px-2 text-[13px]">{put() === undefined ? "-" : inr(put()!)}</td>
      <td class="num px-2 text-muted">{value("PE", put())}</td>
      <td class="px-1"><For each={props.puts}>{(p) => <Held p={p} />}</For></td>
      <td class="num px-2">
        <Show when={synthetic() !== undefined} fallback={<span class="text-muted">-</span>}>
          {Math.round(synthetic()!).toLocaleString("en-IN")}
          <Show when={props.forward !== undefined}><span class="ml-1 text-[11px] text-muted">{rupees(synthetic()! - props.forward!)}</span></Show>
        </Show>
      </td>
    </tr>
  );
}

export default function ChainPage() {
  const app = useApp(), book = useBook(), shown = useShown(), ticks = useTickVersion();
  const held = () => (book.data?.positions ?? []).filter((p) => p.open && (p._opt === "CE" || p._opt === "PE"));

  // what was picked; until then, the first option you hold, or NIFTY
  const [picked, setPicked] = createSignal("");
  const [date, setDate] = createSignal("");
  const [reach, setReach] = createSignal(10);
  const under = createMemo(() => picked() || held()[0]?._under || "NIFTY");
  const expiryAsked = createMemo(() => date() || held().find((p) => p._under === under())?._expiry || "");
  const chain = createQuery(() => ({ queryKey: ["chain", under(), expiryAsked()], queryFn: () => api.chain(under(), expiryAsked()), subscribed: shown(), enabled: app.loggedIn && !!under(), staleTime: 600_000, retry: false }));
  // what you hold comes first in the list, then the indices, then everything else that has options
  const names = createMemo(() => [...new Set([...held().map((p) => p._under), ...INDICES.map((i) => i.name), ...(chain.data?.names ?? [])])]);

  const mine = createMemo(() => held().filter((p) => p._under === under() && p._expiry === chain.data?.expiry));
  const elsewhere = createMemo(() => [...new Set(held().filter((p) => !(p._under === under() && p._expiry === chain.data?.expiry)).map((p) => `${p._under}|${p._expiry}`))]);

  const strikes = createMemo(() => [...new Set((chain.data?.items ?? []).map((i) => i.strike))].sort((a, b) => a - b));
  const bySide = createMemo(() => new Map((chain.data?.items ?? []).map((i) => [`${i.strike}|${i.symbol.slice(-2)}`, i])));
  const spot = useSpot(under);
  // the middle of the screen: the index level, or what you hold, or the middle strike
  const centre = createMemo(() => {
    const at = spot() ?? mine()[0]?._strike ?? strikes()[Math.floor(strikes().length / 2)] ?? 0;
    return strikes().reduce((best, k) => (Math.abs(k - at) < Math.abs(best - at) ? k : best), strikes()[0] ?? 0);
  });
  // the strikes around the middle, and every strike you hold wherever it is
  const rows = createMemo(() => {
    const all = strikes(), mid = all.indexOf(centre()), own = new Set(mine().map((p) => p._strike));
    return all.filter((k, i) => Math.abs(i - mid) <= reach() || own.has(k));
  });
  createEffect(() => {
    if (!shown()) return void want("chain", []);
    want("chain", rows().flatMap((k) => ["CE", "PE"].map((s) => bySide().get(`${k}|${s}`))).filter((i) => !!i).map((i) => ({ exchange: i!.exchange, token: i!.token })));
  });
  onCleanup(() => want("chain", []));
  // F1, F2 and F3 opened over this page start on what it shows
  createEffect(() => {
    const items = chain.data?.items;
    setChainContext(shown() && items?.length ? { under: under(), expiry: chain.data!.expiry, items, middle: centre() } : null);
  });
  onCleanup(() => setChainContext(null));

  // what put-call parity says the underlying is worth at the middle strike: K + call - put
  const forward = createMemo(() => {
    ticks();
    const ce = bySide().get(`${centre()}|CE`), pe = bySide().get(`${centre()}|PE`);
    const c = ce && getLtp(ce.exchange, ce.token), p = pe && getLtp(pe.exchange, pe.token);
    return c === undefined || p === undefined ? undefined : centre() + c - p;
  });
  // intrinsic value is measured from the index level, or from the forward where there is no index
  const reference = () => spot() ?? forward();
  const eat = createMemo(() => { ticks(); return mine().reduce((s, p) => s + (toEat(p, reference()) ?? 0), 0); });
  const all = createMemo(() => [...(book.data?.positions ?? [])].sort((a, b) => Number(b.open) - Number(a.open)));

  const legs = createMemo<Leg[]>(() => mine().map((p) => ({ kind: p._opt as "CE" | "PE", strike: p._strike ?? 0, units: p.net * (p.mult ?? 1), avg: p.avg })));
  const shape = createMemo(() => (legs().length ? shapeOf(legs()) : null));
  const total = createMemo(() => { ticks(); return mine().reduce((s, p) => s + worth(p), 0); });
  const at = (strike: number, side: "CE" | "PE") => mine().filter((p) => p._strike === strike && p._opt === side);
  const cap = (v: number | null | undefined) => (v === null ? "Not capped" : v === undefined ? "-" : `Rs ${inr(Math.round(v))}`);

  return (
    <div class="flex min-h-full flex-col gap-px min-[1260px]:h-full">
      <div class="panel flex flex-wrap items-center gap-3 !rounded-none !border-x-0 px-3 py-1.5">
        <div class="flex items-center gap-1.5 text-[12px] text-muted">Underlying
          <Underlying value={under()} names={names()} onPick={(n) => { setPicked(n); setDate(""); }} />
        </div>
        <label class="flex items-center gap-1.5 text-[12px] text-muted">Expiry
          <select class="field !h-7 !w-36" onChange={(e) => setDate(e.currentTarget.value)}>
            <For each={chain.data?.expiries ?? []}>{(d) => <option value={d} selected={d === chain.data?.expiry}>{d}</option>}</For>
          </select>
        </label>
        <label class="flex items-center gap-1.5 text-[12px] text-muted">Strikes each side
          <select class="field !h-7 !w-20" onChange={(e) => setReach(+e.currentTarget.value)}>
            <For each={[5, 10, 20, 30]}>{(n) => <option value={n} selected={n === reach()}>{n}</option>}</For>
          </select>
        </label>
        <span class="flex-1" />
        <Show when={spot() !== undefined}><span class="text-[12px] text-muted">{under()} <b class="num text-bright">{inr(spot()!)}</b></span></Show>
      </div>

      <dl class="panel grid grid-cols-2 gap-x-6 gap-y-1 !rounded-none !border-x-0 px-3 py-1.5 text-[12px] md:grid-cols-3 lg:grid-cols-6">
        <div><dt class="text-muted">Profit or loss now</dt><dd class={`num money text-[15px] font-semibold ${tone(total())}`}>{mine().length ? `Rs ${rupees(total())}` : "No open options here"}</dd></div>
        <div title="The time value left in what you hold here. Plus: still to come to you from what you sold. Minus: still to be lost on what you bought"><dt class="text-muted">Time value left to eat</dt><dd class={`num money text-[15px] font-semibold ${tone(eat())}`}>{mine().length && reference() !== undefined ? `Rs ${rupees(eat())}` : "-"}</dd></div>
        <div title="Put-call parity: middle strike + call - put. The small figure is how far that is from the index level"><dt class="text-muted">Parity forward</dt><dd class="num text-[13px]">{forward() === undefined ? "-" : Math.round(forward()!).toLocaleString("en-IN")}<Show when={forward() !== undefined && spot() !== undefined}><span class="ml-1 text-muted">{rupees(forward()! - spot()!)} to spot</span></Show></dd></div>
        <div><dt class="text-muted">Breakeven at expiry</dt><dd class="num text-[13px]">{shape()?.breakevens.length ? shape()!.breakevens.map((b) => Math.round(b).toLocaleString("en-IN")).join(" and ") : "-"}</dd></div>
        <div><dt class="text-muted">Most you can make</dt><dd class="num money text-up text-[13px]">{cap(shape()?.maxProfit)}</dd></div>
        <div><dt class="text-muted">Most you can lose</dt><dd class="num money text-down text-[13px]">{cap(shape()?.maxLoss)}</dd></div>
      </dl>

      <Show when={elsewhere().length}>
        <p class="flex flex-wrap items-center gap-2 px-3 py-1 text-[12px] text-muted">You also hold:
          <For each={elsewhere()}>{(k) => { const [n, d] = k.split("|"); return <button type="button" class="btn-ghost btn-sm" onClick={() => { setPicked(n); setDate(d); }}>{n} {d}</button>; }}</For>
        </p>
      </Show>

      <Show when={app.loggedIn} fallback={<div class="panel p-8 text-center text-muted">Log in to see the option chain.</div>}>
        <div class="grid min-h-0 flex-1 gap-2 p-2 min-[1260px]:grid-cols-[minmax(0,720px)_minmax(0,1fr)]">
          <Show when={rows().length} fallback={<div class="panel p-8 text-center text-muted">{chain.isError ? "The option chain could not be read." : chain.isLoading ? "Loading..." : `No options are listed for ${under()}.`}</div>}>
            <div class="panel min-h-0 overflow-auto">
              {/* fixed, equal columns each side keep the strike in the middle; the rows share out the height */}
              <table class="h-full w-full min-w-[720px] table-fixed border-collapse text-[12px]">
                <colgroup>
                  {[82, 116, 56, 62, 64, 62, 56, 116, 106].map((w) => <col style={{ width: `${w}px` }} />)}
                </colgroup>
                <thead class="sticky top-0">
                  <tr class="h-7 border-b border-line bg-raised text-[11px] text-muted">
                    <th class="px-2 text-right font-medium" title="What your open options here make if the underlying ends at this strike, before charges">At expiry</th>
                    <th class="px-1 text-center font-medium">Your calls</th>
                    <th class="px-2 text-right font-medium" title="Time value in the call">Call TV</th>
                    <th class="px-2 text-right font-medium">Call</th>
                    <th class="px-2 text-center font-medium">Strike</th>
                    <th class="px-2 text-left font-medium">Put</th>
                    <th class="px-2 text-left font-medium" title="Time value in the put">Put TV</th>
                    <th class="px-1 text-center font-medium">Your puts</th>
                    <th class="px-2 text-left font-medium" title="Put-call parity: strike + call - put. The small figure is the gap from the middle strike's: far from zero means the call or the put is out of line">Parity</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={rows()}>{(k) => <Strike k={k} ce={bySide().get(`${k}|CE`)} pe={bySide().get(`${k}|PE`)} calls={at(k, "CE")} puts={at(k, "PE")}
                    middle={k === centre() && spot() !== undefined} at={reference()} forward={forward()} ending={legs().length ? payoffAt(legs(), k) : null} />}</For>
                </tbody>
              </table>
            </div>
          </Show>
          {/* the Desk's own positions table, in its short form */}
          <section class="panel flex min-h-0 flex-col overflow-hidden" aria-label="Positions">
            <header class="pane-strip">
              <h2 class="pane-tab"><Briefcase size={14} />Positions<span class="count">{all().filter((p) => p.open).length}</span></h2>
            </header>
            <div class="min-h-0 flex-1 overflow-auto">
              <PositionsTable id="chain-positions" brief rows={all()} d="roomy" picked={[]} onPick={() => {}} totalName="Total" empty="No positions."
                on={{ view: (p) => { if (p.open) { setPicked(p._under); setDate(p._expiry ?? ""); } }, addSl: () => {}, exit: () => {}, convert: () => {} }} />
            </div>
          </section>
        </div>
      </Show>
    </div>
  );
}
