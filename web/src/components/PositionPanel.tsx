import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Briefcase, CircleCheck, Layers, LogOut, SquareCheck, X } from "lucide-react";
import { expiryKey, expiryShort, found, inr, niceName, posId, sgn, type Position } from "../api";
import { useFunds } from "../hooks";
import { useTickVersion } from "../ticks";
import { onScreen } from "../screen";
import { premiumOf } from "../premium";
import PremiumFigure from "./PremiumFigure";
import PayoffDialog, { payoffGroups } from "./PayoffDialog";
import { saveCsv } from "../csv";
import { getLtp } from "../ticks";
import { ChartSpline, Download } from "lucide-react";
import PositionsTable, { livePnl, type PositionHandlers } from "./PositionsTable";
import FilterButton, { Choice, FilterRow, Select } from "./FilterButton";
import { OptionChip } from "./InstrumentCell";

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

function Figure({ label, tip, money = true, children }: { label: string; tip: string; money?: boolean; children: ReactNode }) {
  return (
    <div className="stat" title={tip}>
      <span className="stat-name">{label}</span>
      <span className={`num stat-value ${money ? "money" : ""}`}>{children}</span>
    </div>
  );
}

const TABS = [
  { id: "open" as const, label: "Open positions", icon: Briefcase, tip: "Positions you still hold" },
  { id: "closed" as const, label: "Closed positions", icon: CircleCheck, tip: "Positions squared off today" },
  { id: "all" as const, label: "All positions", icon: Layers, tip: "Open and closed together" },
];
type Show = (typeof TABS)[number]["id"];

/** the words for each filter that is on, and the field it switches off */
const NAMES: Partial<Record<keyof F, Record<string, string>>> = {
  opt: { CE: "CE", PE: "PE" }, dir: { long: "Long", short: "Short" }, result: { profit: "Profit", loss: "Loss" },
  product: { mis: "Intraday", cf: "Carry forward" }, source: { today: "Traded today", carried: "Brought forward" },
};

/** Positions with their day figures, filters, and checkboxes to add up chosen legs. */
export default function PositionPanel({ id, positions, loggedIn, on, onExitAll, fill, lead, multi }: {
  id: string; positions: Position[]; loggedIn: boolean; on: PositionHandlers; onExitAll: () => void; fill?: boolean;
  /** drawn before the tabs */
  lead?: ReactNode;
  /** several accounts together: their money added up; "exit all" then covers the ticked accounts */
  multi?: { money: { used: number; cash: number; partial: boolean } | null; accounts: number };
}) {
  useTickVersion(); // figures follow every price
  const own = useFunds().data;
  const funds = multi ? multi.money : own;
  const [show, setShow] = useState<Show>("open");
  const [byTab, setByTab] = useState<Record<Show, F>>({ open: NONE, closed: NONE, all: NONE });
  const f = byTab[show];
  const set = (p: Partial<F>) => setByTab((x) => ({ ...x, [show]: { ...x[show], ...p } }));
  const [picked, setPicked] = useState<string[]>([]);
  const [group, setGroup] = useState<"none" | "under" | "expiry" | "account" | "instrument">(multi ? "account" : "none");
  const box = useRef<HTMLElement>(null);
  const [payoff, setPayoff] = useState(false);

  // how each underlying is doing, for the tab on screen
  const byUnder = [...positions.filter((p) => show === "all" || (show === "open") === p.open).reduce((m, p) => {
    const x = m.get(p._under) ?? { pnl: 0, legs: 0 };
    return m.set(p._under, { pnl: x.pnl + livePnl(p), legs: x.legs + 1 });
  }, new Map<string, { pnl: number; legs: number }>())];

  const rows = positions.filter((p) => (show === "all" || (show === "open") === p.open) && matches(f, p));
  const unders = useMemo(() => [...new Set(positions.map((p) => p._under))].sort(), [positions]);
  const expiries = useMemo(() => [...new Set(positions.map((p) => p._expiry).filter(Boolean) as string[])].sort((a, b) => expiryKey(a) - expiryKey(b)), [positions]);
  const open = positions.filter((p) => p.open);
  const chosen = positions.filter((p) => picked.includes(posId(p)));
  const premium = premiumOf(positions);
  const picks = premiumOf(chosen);
  // legs of one underlying in equal size: their premiums add up to one price, as traders quote a straddle
  const combined = chosen.length > 1 && picks.count === chosen.length && chosen.every((p) => p._under === chosen[0]._under && Math.abs(p.net) === Math.abs(chosen[0].net))
    ? picks.net / Math.abs(chosen[0].net) : null;

  const mis = positions.filter(isMis), cf = positions.filter((p) => !isMis(p));
  const misOpen = mis.filter((p) => p.open).length;
  const on_ = (Object.keys(f) as (keyof F)[]).filter((k) => f[k]);
  const filtered = on_.length > 0;
  const applied = on_.map((k) => ({
    label: k === "q" ? `"${f.q}"` : k === "expiry" ? expiryShort(f.expiry) : k === "under" ? f.under : NAMES[k]?.[f[k]] ?? f[k],
    off: () => set({ [k]: "" } as Partial<F>),
  }));
  const inTab = positions.filter((p) => show === "all" || (show === "open") === p.open).length;

  // an alert at the top asks to be shown its row: clear what could hide it, scroll there and flash it
  useEffect(() => {
    const focus = (e: Event) => {
      // only the panel on screen answers; the Desk keeps its tab when the Positions page is shown
      if (!onScreen(box.current)) return;
      const key = (e as CustomEvent<string>).detail;
      setByTab((x) => ({ ...x, all: NONE })); setShow("all");
      window.setTimeout(() => {
        const row = box.current?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(key)}"]`);
        if (!row || !onScreen(row)) return;
        row.scrollIntoView({ block: "center" });
        row.classList.add("flash");
        window.setTimeout(() => row.classList.remove("flash"), 3200);
      }, 120);
    };
    window.addEventListener("ex-focus", focus);
    return () => window.removeEventListener("ex-focus", focus);
  }, []);

  return (
    <section ref={box} className={`panel flex flex-col overflow-hidden ${fill ? "min-h-0 flex-1" : "shrink-0"}`}>
      {payoff && <PayoffDialog positions={rows.some((p) => p.open) ? rows : positions} onClose={() => setPayoff(false)} />}
      <header className="pane-strip">
        {lead}
        <div className="pane-tabs" role="tablist">
          {TABS.map((t) => {
            const n = t.id === "open" ? open.length : t.id === "closed" ? positions.length - open.length : positions.length;
            return (
              <button type="button" role="tab" key={t.id} aria-selected={show === t.id} title={t.tip} className="pane-tab" onClick={() => setShow(t.id)}>
                <t.icon size={14} aria-hidden />{t.label}<span className={`count ${show === t.id ? "" : "quiet"}`}>{n}</span>
              </button>
            );
          })}
        </div>
        <div className="flex-1" />
        {payoffGroups(positions).length > 0 && (
          <button type="button" className="filter-btn" title="Where your option legs make and lose money at expiry" onClick={() => setPayoff(true)}><ChartSpline size={13} aria-hidden />Payoff</button>
        )}
        <button type="button" className="filter-btn" disabled={!rows.length} title="Save the rows shown as a CSV file" onClick={() => saveCsv("positions",
          ["Account", "Symbol", "Product", "Net qty", "Avg", "LTP", "MTM", "Bought", "Buy avg", "Sold", "Sell avg", "Stop loss qty"],
          rows.map((p) => [p._acct?.label ?? "", p.symbol, p.product, p.net, p.avg, getLtp(p.exchange, p.token) ?? p.ltp, livePnl(p).toFixed(2), p.buyqty, p.buyavg, p.sellqty, p.sellavg, p.sl_qty]))}><Download size={13} aria-hidden />CSV</button>
        <FilterButton active={applied} onClear={() => set(NONE)} result={`${rows.length} of ${inTab} rows`}>
          <FilterRow label="Symbol">
            <input value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search symbol" aria-label="Search symbol" autoFocus className="input !h-[28px] !text-[12px]" />
          </FilterRow>
          <FilterRow label="Underlying"><Select label="Underlying" value={f.under} onChange={(under) => set({ under })} options={unders.map((u) => [u, u])} /></FilterRow>
          <FilterRow label="Expiry"><Select label="Expiry" value={f.expiry} onChange={(expiry) => set({ expiry })} options={expiries.map((e) => [e, expiryShort(e)])} /></FilterRow>
          <FilterRow label="Option"><Choice value={f.opt} onChange={(v) => set({ opt: v as F["opt"] })} choices={[{ id: "CE", label: <OptionChip kind="CE" />, tone: "ce" }, { id: "PE", label: <OptionChip kind="PE" />, tone: "pe" }]} /></FilterRow>
          <FilterRow label="Direction"><Choice value={f.dir} onChange={(v) => set({ dir: v as F["dir"] })} choices={[{ id: "long", label: "Long", tone: "buy" }, { id: "short", label: "Short", tone: "sell" }]} /></FilterRow>
          <FilterRow label="Result"><Choice value={f.result} onChange={(v) => set({ result: v as F["result"] })} choices={[{ id: "profit", label: "Profit", tone: "up" }, { id: "loss", label: "Loss", tone: "down" }]} /></FilterRow>
          <FilterRow label="Product"><Choice value={f.product} onChange={(v) => set({ product: v as F["product"] })} choices={[{ id: "mis", label: "Intraday" }, { id: "cf", label: "Carry forward" }]} /></FilterRow>
          <FilterRow label="Taken"><Choice value={f.source} onChange={(v) => set({ source: v as F["source"] })} choices={[{ id: "today", label: "Today" }, { id: "carried", label: "Brought forward" }]} /></FilterRow>
          <FilterRow label="Group by">
            <select value={group} aria-label="Group by" onChange={(e) => setGroup(e.target.value as typeof group)} className="h-[28px] w-full cursor-pointer rounded-md border border-line-strong bg-field px-1.5 text-[12px] text-bright outline-none">
              {multi && <><option value="account">Account</option><option value="instrument">Instrument</option></>}<option value="none">None</option><option value="under">Underlying</option><option value="expiry">Expiry</option>
            </select>
          </FilterRow>
        </FilterButton>
        <button type="button" className="act act-all" disabled={multi ? !multi.accounts : !open.length} onClick={onExitAll}
          title={multi ? "Close every open position in the ticked accounts. The accounts are listed first" : "Close every open position at market"}><LogOut size={13} aria-hidden />{multi ? `Exit all · ${multi.accounts} acct` : "Exit all"}</button>
      </header>

      <div className="flex flex-wrap items-stretch gap-1.5 border-b border-line px-2 py-1.5">
        <Figure label="Total MTM" tip="Open and closed positions together"><span className={tone(sum(positions))}>{positions.length ? sgn(sum(positions)) : "-"}</span></Figure>
        <Figure label="Intraday (MIS) MTM" tip="Positions in MIS, closed the same day"><span className={tone(sum(mis))}>{mis.length ? sgn(sum(mis)) : "-"}</span></Figure>
        <Figure label="Carry forward MTM" tip="Positions in NRML or CNC, which can stay overnight"><span className={tone(sum(cf))}>{cf.length ? sgn(sum(cf)) : "-"}</span></Figure>
        {premium.count > 0 && (
          <>
            <Figure label="Premium received" tip="Premium of the options you have sold and still hold, at their average price">{inr(premium.received)}</Figure>
            <Figure label="Premium paid" tip="Premium of the options you have bought and still hold, at their average price">{inr(premium.paid)}</Figure>
            <Figure label="Net premium" tip="Premium received less premium paid. Cr: you took in more than you paid. Dr: you paid more"><PremiumFigure value={premium.net} /></Figure>
          </>
        )}
        <Figure label="Margin used" tip="Margin blocked by your positions and orders">{funds ? inr(funds.used) : "-"}</Figure>
        <Figure label="Cash free" tip="Cash available to trade">{funds ? inr(funds.cash) : "-"}</Figure>
        <Figure money={false} label="Intraday still open" tip="MIS positions that have to be squared off today"><span className={misOpen ? "text-warn-ink" : "text-up"}>{misOpen}</span></Figure>
      </div>

      {byUnder.length > 1 && (
        <div className="under-strip" role="group" aria-label="By underlying">
          {byUnder.map(([under, x]) => (
            <button key={under} type="button" aria-pressed={f.under === under} title={f.under === under ? "Show every underlying" : `Show only ${under}`} onClick={() => set({ under: f.under === under ? "" : under })}>
              <b>{under}</b>
              <span className="text-muted">{x.legs} leg{x.legs > 1 ? "s" : ""}</span>
              <span className={`num money ${x.pnl > 0 ? "text-up" : x.pnl < 0 ? "text-down" : "text-muted"}`}>{sgn(x.pnl)}</span>
            </button>
          ))}
        </div>
      )}

      {chosen.length > 0 && (
        <div className="selected-bar">
          <SquareCheck size={14} aria-hidden />
          <span className="font-semibold">{chosen.length} leg{chosen.length > 1 ? "s" : ""} chosen</span>
          <span>MTM <b className={`num money ${tone(sum(chosen))}`}>{sgn(sum(chosen))}</b></span>
          <span className="text-muted">Intraday <b className={`num money ${tone(sum(chosen.filter(isMis)))}`}>{sgn(sum(chosen.filter(isMis)))}</b></span>
          <span className="text-muted">Carry forward <b className={`num money ${tone(sum(chosen.filter((p) => !isMis(p))))}`}>{sgn(sum(chosen.filter((p) => !isMis(p))))}</b></span>
          {picks.count > 0 && <span className="text-muted">Net premium <PremiumFigure value={picks.net} /></span>}
          {combined !== null && <span className="text-muted" title="Premium of the chosen legs added per quantity, as for a straddle or strangle">Combined <PremiumFigure value={combined} /> per qty</span>}
          <button type="button" className="btn-ghost btn-sm ml-auto" onClick={() => setPicked([])}><X size={13} aria-hidden />Clear choice</button>
        </div>
      )}

      <div className={fill ? "min-h-0 flex-1 overflow-y-auto" : ""}>
        {!loggedIn ? <div className="p-8 text-center text-muted">{multi ? "Tick a logged in account to see its positions." : "Log in to see positions."}</div> : (
          <PositionsTable id={id} rows={rows} d="roomy" group={group} on={on} picked={picked} onPick={setPicked}
            totalName={filtered || show !== "all" ? (filtered ? "Shown total" : show === "open" ? "Open total" : "Closed total") : "Day total"}
            empty={filtered ? "No positions match the filters." : show === "closed" ? "No position has been closed today." : "No open positions."} />
        )}
      </div>
    </section>
  );
}
