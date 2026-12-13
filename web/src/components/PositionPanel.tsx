import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import Briefcase from "lucide-solid/icons/briefcase";
import ChartSpline from "lucide-solid/icons/chart-spline";
import CircleCheck from "lucide-solid/icons/circle-check";
import Download from "lucide-solid/icons/download";
import Layers from "lucide-solid/icons/layers";
import LogOut from "lucide-solid/icons/log-out";
import SquareCheck from "lucide-solid/icons/square-check";
import X from "lucide-solid/icons/x";
import { expiryKey, expiryShort, found, inr, niceName, posId, sgn, type Position } from "../api";
import { useFunds } from "../hooks";
import { getLtp, useTickVersion } from "../ticks";
import { onScreen } from "../screen";
import { premiumOf } from "../premium";
import PremiumFigure from "./PremiumFigure";
import PayoffDialog, { payoffGroups } from "./PayoffDialog";
import { saveCsv } from "../csv";
import PositionsTable, { livePnl, type PositionHandlers } from "./PositionsTable";
import FilterButton, { Choice, FilterRow, Select } from "./FilterButton";
import { OptionChip } from "./InstrumentCell";
import { focusMe, Keyed } from "../ext";

const isMis = (p: Position) => p.product === "INTRADAY";
/** quantity brought over from an earlier day */
const carried = (p: Position) => !!p.cfqty;
const traded = (p: Position) => p.buyqty > 0 || p.sellqty > 0;

type F = { q: string; under: string; expiry: string; opt: "" | "CE" | "PE"; dir: "" | "long" | "short"; result: "" | "profit" | "loss"; product: "" | "mis" | "cf"; source: "" | "today" | "carried" };
const NONE: F = { q: "", under: "", expiry: "", opt: "", dir: "", result: "", product: "", source: "" };

const matches = (f: F, p: Position) =>
  (!f.q || found(f.q, `${niceName(p)} ${expiryShort(p._expiry)} ${p.symbol}`)) &&
  (!f.under || p._under === f.under) && (!f.expiry || p._expiry === f.expiry) && (!f.opt || p._opt === f.opt) &&
  (!f.dir || (f.dir === "long" ? p.net > 0 : p.net < 0)) &&
  (!f.result || (f.result === "profit" ? livePnl(p) > 0 : livePnl(p) < 0)) &&
  (!f.product || (f.product === "mis") === isMis(p)) &&
  (!f.source || (f.source === "today" ? traded(p) : carried(p)));

const sum = (rows: Position[]) => rows.reduce((s, p) => s + livePnl(p), 0);
const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-text");

function Figure(props: { label: string; tip: string; money?: boolean; children: JSX.Element }) {
  return (
    <div class="stat" title={props.tip}>
      <span class="stat-name">{props.label}</span>
      <span class={`num stat-value ${props.money === false ? "" : "money"}`}>{props.children}</span>
    </div>
  );
}

const TABS = [
  { id: "open" as const, label: "Open positions", icon: Briefcase, tip: "Positions you still hold" },
  { id: "closed" as const, label: "Closed positions", icon: CircleCheck, tip: "Positions squared off today" },
  { id: "all" as const, label: "All positions", icon: Layers, tip: "Open and closed together" },
];
type Show_ = (typeof TABS)[number]["id"];

/** the words for each filter that is on, and the field it switches off */
const NAMES: Partial<Record<keyof F, Record<string, string>>> = {
  opt: { CE: "CE", PE: "PE" }, dir: { long: "Long", short: "Short" }, result: { profit: "Profit", loss: "Loss" },
  product: { mis: "Intraday", cf: "Carry forward" }, source: { today: "Traded today", carried: "Brought forward" },
};

type Group = "none" | "under" | "expiry" | "account" | "instrument";

/** Positions with their day figures, filters, and checkboxes to add up chosen legs. */
export default function PositionPanel(props: {
  id: string; positions: Position[]; loggedIn: boolean; on: PositionHandlers; onExitAll: () => void; fill?: boolean;
  /** drawn before the tabs */
  lead?: JSX.Element;
  /** several accounts together: their money added up; "exit all" then covers the ticked accounts */
  multi?: { money: { used: number; cash: number; partial: boolean } | null; accounts: number };
}) {
  const ticks = useTickVersion(); // figures follow every price
  const own = useFunds();
  const funds = () => (props.multi ? props.multi.money : own.data);
  const [show, setShow] = createSignal<Show_>("open");
  const [byTab, setByTab] = createSignal<Record<Show_, F>>({ open: NONE, closed: NONE, all: NONE });
  const f = () => byTab()[show()];
  const set = (p: Partial<F>) => setByTab((x) => ({ ...x, [show()]: { ...x[show()], ...p } }));
  const [picked, setPicked] = createSignal<string[]>([]);
  const [group, setGroup] = createSignal<Group>(props.multi ? "account" : "none");
  let box!: HTMLElement;
  const [payoff, setPayoff] = createSignal(false);

  const inTab = createMemo(() => props.positions.filter((p) => show() === "all" || (show() === "open") === p.open));
  // how each underlying is doing, for the tab on screen
  const byUnder = createMemo(() => {
    ticks();
    return [...inTab().reduce((m, p) => {
      const x = m.get(p._under) ?? { pnl: 0, legs: 0 };
      return m.set(p._under, { pnl: x.pnl + livePnl(p), legs: x.legs + 1 });
    }, new Map<string, { pnl: number; legs: number }>())];
  });
  const rows = createMemo(
    () => { if (f().result) ticks(); return inTab().filter((p) => matches(f(), p)); },
    [] as Position[], { equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) },
  );
  const unders = createMemo(() => [...new Set(props.positions.map((p) => p._under))].sort());
  const expiries = createMemo(() => [...new Set(props.positions.map((p) => p._expiry).filter(Boolean) as string[])].sort((a, b) => expiryKey(a) - expiryKey(b)));
  const open = createMemo(() => props.positions.filter((p) => p.open));
  const chosen = createMemo(() => props.positions.filter((p) => picked().includes(posId(p))));
  const premium = createMemo(() => premiumOf(props.positions));
  const picks = createMemo(() => premiumOf(chosen()));
  // legs of one underlying in equal size: their premiums add up to one price, as traders quote a straddle
  const combined = () => {
    const c = chosen();
    return c.length > 1 && picks().count === c.length && c.every((p) => p._under === c[0]._under && Math.abs(p.net) === Math.abs(c[0].net)) ? picks().net / Math.abs(c[0].net) : null;
  };

  const mis = createMemo(() => props.positions.filter(isMis)), cf = createMemo(() => props.positions.filter((p) => !isMis(p)));
  const misOpen = () => mis().filter((p) => p.open).length;
  const on_ = () => (Object.keys(f()) as (keyof F)[]).filter((k) => f()[k]);
  const filtered = () => on_().length > 0;
  const applied = createMemo(() => on_().map((k) => ({
    label: k === "q" ? `"${f().q}"` : k === "expiry" ? expiryShort(f().expiry) : k === "under" ? f().under : NAMES[k]?.[f()[k]] ?? f()[k],
    off: () => set({ [k]: "" } as Partial<F>),
  })));

  /** a total that moves with the prices */
  const Total = (p: { rows: Position[] }) => {
    const v = createMemo(() => { ticks(); return sum(p.rows); });
    return <span class={tone(v())}>{p.rows.length ? sgn(v()) : "-"}</span>;
  };
  const Chosen = (p: { rows: Position[]; class?: string }) => {
    const v = createMemo(() => { ticks(); return sum(p.rows); });
    return <b class={`num money ${tone(v())}`}>{sgn(v())}</b>;
  };

  // an alert at the top asks to be shown its row: clear what could hide it, scroll there and flash it
  const focus = (e: Event) => {
    // only the panel on screen answers; the Desk keeps its tab when the Positions page is shown
    if (!onScreen(box)) return;
    const key = (e as CustomEvent<string>).detail;
    setByTab((x) => ({ ...x, all: NONE })); setShow("all");
    window.setTimeout(() => {
      const row = box.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(key)}"]`);
      if (!row || !onScreen(row)) return;
      row.scrollIntoView({ block: "center" });
      row.classList.add("flash");
      window.setTimeout(() => row.classList.remove("flash"), 3200);
    }, 120);
  };
  window.addEventListener("ex-focus", focus);
  onCleanup(() => window.removeEventListener("ex-focus", focus));

  const exportCsv = () => saveCsv("positions",
    ["Account", "Symbol", "Product", "Net qty", "Avg", "LTP", "MTM", "Bought", "Buy avg", "Sold", "Sell avg", "Stop loss qty"],
    rows().map((p) => [p._acct?.label ?? "", p.symbol, p.product, p.net, p.avg, getLtp(p.exchange, p.token) ?? p.ltp, livePnl(p).toFixed(2), p.buyqty, p.buyavg, p.sellqty, p.sellavg, p.sl_qty]));

  return (
    <section ref={box} class={`panel flex flex-col overflow-hidden ${props.fill ? "min-h-0 flex-1" : "shrink-0"}`}>
      <Show when={payoff()}><PayoffDialog positions={rows().some((p) => p.open) ? rows() : props.positions} onClose={() => setPayoff(false)} /></Show>
      <header class="pane-strip">
        {props.lead}
        <div class="pane-tabs" role="tablist">
          <For each={TABS}>
            {(t) => {
              const n = () => (t.id === "open" ? open().length : t.id === "closed" ? props.positions.length - open().length : props.positions.length);
              return (
                <button type="button" role="tab" aria-selected={show() === t.id} title={t.tip} class="pane-tab" onClick={() => setShow(t.id)}>
                  <Dynamic component={t.icon} size={14} />{t.label}<span class={`count ${show() === t.id ? "" : "quiet"}`}>{n()}</span>
                </button>
              );
            }}
          </For>
        </div>
        <div class="flex-1" />
        <Show when={payoffGroups(props.positions).length > 0}>
          <button type="button" class="filter-btn" title="Where your option legs make and lose money at expiry" onClick={() => setPayoff(true)}><ChartSpline size={13} />Payoff</button>
        </Show>
        <button type="button" class="filter-btn" disabled={!rows().length} title="Save the rows shown as a CSV file" onClick={exportCsv}><Download size={13} />CSV</button>
        <FilterButton active={applied()} onClear={() => set(NONE)} result={`${rows().length} of ${inTab().length} rows`}>
          <FilterRow label="Symbol">
            <input ref={focusMe} value={f().q} onInput={(e) => set({ q: e.currentTarget.value })} placeholder="Search symbol" aria-label="Search symbol" class="input !h-[28px] !text-[12px]" />
          </FilterRow>
          <FilterRow label="Underlying"><Select label="Underlying" value={f().under} onChange={(under) => set({ under })} options={unders().map((u) => [u, u])} /></FilterRow>
          <FilterRow label="Expiry"><Select label="Expiry" value={f().expiry} onChange={(expiry) => set({ expiry })} options={expiries().map((e) => [e, expiryShort(e)])} /></FilterRow>
          <FilterRow label="Option"><Choice value={f().opt} onChange={(v) => set({ opt: v as F["opt"] })} choices={[{ id: "CE", label: <OptionChip kind="CE" />, tone: "ce" }, { id: "PE", label: <OptionChip kind="PE" />, tone: "pe" }]} /></FilterRow>
          <FilterRow label="Direction"><Choice value={f().dir} onChange={(v) => set({ dir: v as F["dir"] })} choices={[{ id: "long", label: "Long", tone: "buy" }, { id: "short", label: "Short", tone: "sell" }]} /></FilterRow>
          <FilterRow label="Result"><Choice value={f().result} onChange={(v) => set({ result: v as F["result"] })} choices={[{ id: "profit", label: "Profit", tone: "up" }, { id: "loss", label: "Loss", tone: "down" }]} /></FilterRow>
          <FilterRow label="Product"><Choice value={f().product} onChange={(v) => set({ product: v as F["product"] })} choices={[{ id: "mis", label: "Intraday" }, { id: "cf", label: "Carry forward" }]} /></FilterRow>
          <FilterRow label="Taken"><Choice value={f().source} onChange={(v) => set({ source: v as F["source"] })} choices={[{ id: "today", label: "Today" }, { id: "carried", label: "Brought forward" }]} /></FilterRow>
          <FilterRow label="Group by">
            <select value={group()} aria-label="Group by" onChange={(e) => setGroup(e.currentTarget.value as Group)} class="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none">
              {props.multi && <><option value="account" selected={group() === "account"}>Account</option><option value="instrument" selected={group() === "instrument"}>Instrument</option></>}
              <option value="none" selected={group() === "none"}>None</option><option value="under" selected={group() === "under"}>Underlying</option><option value="expiry" selected={group() === "expiry"}>Expiry</option>
            </select>
          </FilterRow>
        </FilterButton>
        <button type="button" class="act act-all" disabled={props.multi ? !props.multi.accounts : !open().length} onClick={() => props.onExitAll()}
          title={props.multi ? "Close every open position in the ticked accounts. The accounts are listed first" : "Close every open position at market"}><LogOut size={13} />{props.multi ? `Exit all · ${props.multi.accounts} acct` : "Exit all"}</button>
      </header>

      <div class="flex flex-wrap items-stretch gap-1.5 border-b border-line px-2 py-1.5">
        <Figure label="Total MTM" tip="Open and closed positions together"><Total rows={props.positions} /></Figure>
        <Figure label="Intraday (MIS) MTM" tip="Positions in MIS, closed the same day"><Total rows={mis()} /></Figure>
        <Figure label="Carry forward MTM" tip="Positions in NRML or CNC, which can stay overnight"><Total rows={cf()} /></Figure>
        <Show when={premium().count > 0}>
          <Figure label="Premium received" tip="Premium of the options you have sold and still hold, at their average price">{inr(premium().received)}</Figure>
          <Figure label="Premium paid" tip="Premium of the options you have bought and still hold, at their average price">{inr(premium().paid)}</Figure>
          <Figure label="Net premium" tip="Premium received less premium paid. Cr: you took in more than you paid. Dr: you paid more"><PremiumFigure value={premium().net} /></Figure>
        </Show>
        <Figure label="Margin used" tip="Margin blocked by your positions and orders">{funds() ? inr(funds()!.used) : "-"}</Figure>
        <Figure label="Cash free" tip="Cash available to trade">{funds() ? inr(funds()!.cash) : "-"}</Figure>
        <Figure money={false} label="Intraday still open" tip="MIS positions that have to be squared off today"><span class={misOpen() ? "text-warn-ink" : "text-up"}>{misOpen()}</span></Figure>
      </div>

      <Show when={byUnder().length > 1}>
        <div class="under-strip" role="group" aria-label="By underlying">
          <Keyed each={byUnder()} by={(x) => x[0]}>
            {(x, under) => (
              <button type="button" aria-pressed={f().under === under} title={f().under === under ? "Show every underlying" : `Show only ${under}`} onClick={() => set({ under: f().under === under ? "" : under })}>
                <b>{under}</b>
                <span class="text-muted">{x()[1].legs} leg{x()[1].legs > 1 ? "s" : ""}</span>
                <span class={`num money ${x()[1].pnl > 0 ? "text-up" : x()[1].pnl < 0 ? "text-down" : "text-muted"}`}>{sgn(x()[1].pnl)}</span>
              </button>
            )}
          </Keyed>
        </div>
      </Show>

      <Show when={chosen().length > 0}>
        <div class="selected-bar">
          <SquareCheck size={14} />
          <span class="font-semibold">{chosen().length} leg{chosen().length > 1 ? "s" : ""} chosen</span>
          <span>MTM <Chosen rows={chosen()} /></span>
          <span class="text-muted">Intraday <Chosen rows={chosen().filter(isMis)} /></span>
          <span class="text-muted">Carry forward <Chosen rows={chosen().filter((p) => !isMis(p))} /></span>
          {picks().count > 0 && <span class="text-muted">Net premium <PremiumFigure value={picks().net} /></span>}
          {combined() !== null && <span class="text-muted" title="Premium of the chosen legs added per quantity, as for a straddle or strangle">Combined <PremiumFigure value={combined()!} /> per qty</span>}
          <button type="button" class="btn-ghost btn-sm ml-auto" onClick={() => setPicked([])}><X size={13} />Clear choice</button>
        </div>
      </Show>

      <div class={props.fill ? "min-h-0 flex-1 overflow-y-auto" : ""}>
        <Show when={props.loggedIn} fallback={<div class="p-8 text-center text-muted">{props.multi ? "Tick a logged in account to see its positions." : "Log in to see positions."}</div>}>
          <PositionsTable id={props.id} rows={rows()} d="roomy" group={group()} on={props.on} picked={picked()} onPick={setPicked}
            totalName={filtered() || show() !== "all" ? (filtered() ? "Shown total" : show() === "open" ? "Open total" : "Closed total") : "Day total"}
            empty={filtered() ? "No positions match the filters." : show() === "closed" ? "No position has been closed today." : "No open positions."} />
        </Show>
      </div>
    </section>
  );
}
