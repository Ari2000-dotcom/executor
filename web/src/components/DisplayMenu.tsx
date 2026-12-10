import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bookmark, Check, LayoutGrid, Palette, RotateCcw, SlidersHorizontal, Table2, Type, Undo2, X } from "lucide-react";
import FontSelect from "./FontSelect";
import { CHOICES, loadMine, loadPrefs, NEEDS, PRESETS, same, saveMine, savePrefs, START, type Prefs } from "../prefs";
import { useEscape, useOnlySidePanel } from "../overlay";

const TABS = [
  { id: "presets", label: "Presets", icon: Bookmark },
  { id: "colours", label: "Colours", icon: Palette },
  { id: "table", label: "Table", icon: Table2 },
  { id: "text", label: "Text", icon: Type },
  { id: "layout", label: "Layout", icon: LayoutGrid },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Is this font on the computer? A font that is missing measures the same as its fallback. */
function installed(font: string) {
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return true;
  const wide = (family: string) => { pen.font = `32px ${family}`; return pen.measureText("Quantity 1234567890 WMil").width; };
  return wide(`"${font}", monospace`) !== wide("monospace") || wide(`"${font}", serif`) !== wide("serif");
}
const offered = (k: "font" | "digits") => CHOICES[k].filter(([id]) => !NEEDS[id] || installed(NEEDS[id]));

/** Colours, table, text and layout, chosen by the person looking at the screen.
 *  It opens at the side so the screen behind shows each change at once. */
export default function DisplayMenu() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("presets");
  const [p, setP] = useState(loadPrefs);
  const [before, setBefore] = useState(p); // as it was when the panel was opened, for Undo
  const [mine, setMine] = useState(loadMine);
  useEscape(() => setOpen(false), open);
  useOnlySidePanel("appearance", open, () => setOpen(false));
  // pop-ups step aside, so they never cover the Done button
  useEffect(() => {
    if (!open) return;
    document.documentElement.dataset.side = "appearance";
    return () => { delete document.documentElement.dataset.side; };
  }, [open]);
  const save = (next: Prefs) => { setP(next); savePrefs(next); };

  /** one setting as a grid of buttons; `look` draws what each choice looks like */
  const pick = <K extends keyof Prefs>(k: K, title: string, columns: number, look?: (id: Prefs[K], label: string) => ReactNode) => (
    <section>
      <h3 className="label">{title}</h3>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {(CHOICES[k] as unknown as [Prefs[K], string][]).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={p[k] === id} className="choice" onClick={() => save({ ...p, [k]: id })}>
            {look ? look(id, label) : label}
            {p[k] === id && <Check size={11} aria-hidden className="tick" />}
          </button>
        ))}
      </div>
    </section>
  );

  const preset = (key: string, name: string, about: string, next: Prefs) => (
    <button key={key} type="button" aria-pressed={same(p, next)} className="choice !flex-col !items-start !gap-0.5 !px-2.5 !py-2 text-left" onClick={() => save(next)}>
      <span className="text-[13px] font-semibold text-bright">{name}</span>
      <span className="text-[11.5px] leading-snug text-muted">{about}</span>
      {same(p, next) && <Check size={11} aria-hidden className="tick" />}
    </button>
  );

  return (
    <div className="flex items-center">
      <button type="button" className="icon-btn" aria-expanded={open} title="Appearance" aria-label="Appearance" onClick={() => { if (!open) setBefore(p); setOpen((o) => !o); }}>
        <SlidersHorizontal size={15} aria-hidden />
      </button>
      {open && createPortal(
        <aside role="dialog" aria-label="Appearance" className="pop fixed bottom-0 right-0 top-0 z-50 flex w-[372px] max-w-[94vw] flex-col border-l border-line-strong bg-panel text-[13px] text-text shadow-pop">
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line-strong bg-raised pl-3 pr-2">
            <SlidersHorizontal size={15} aria-hidden className="text-muted" />
            <h2 className="flex-1 text-[14px] text-bright">Appearance</h2>
            <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => setOpen(false)}><X size={16} aria-hidden /></button>
          </header>
          <div className="appear-tabs" role="tablist">
            {TABS.map((t) => (
              <button type="button" role="tab" key={t.id} aria-selected={tab === t.id} onClick={() => setTab(t.id)}><t.icon size={15} aria-hidden />{t.label}</button>
            ))}
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
            {tab === "presets" && (
              <>
                <div className="grid grid-cols-2 gap-1.5">{PRESETS.map((x) => preset(x.id, x.name, x.about, { ...START, ...x.set }))}</div>
                <section>
                  <h3 className="label">My layout</h3>
                  <div className="grid grid-cols-2 gap-1.5">
                    {mine ? preset("mine", "My layout", "What you saved", mine) : <p className="self-center text-[12px] text-muted">Nothing saved yet.</p>}
                    <button type="button" className="btn-ghost !h-auto min-h-[40px]" onClick={() => { saveMine(p); setMine(p); }}><Bookmark size={13} aria-hidden />{mine ? "Save over it" : "Save this one"}</button>
                  </div>
                </section>
              </>
            )}
            {tab === "colours" && (
              <>
                {pick("theme", "Theme", 3, (id, label) => (
                  <span data-theme={id} className="flex w-full items-center gap-1.5 rounded-sm bg-panel px-1.5 py-1 text-left">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-buy" /><span className="truncate text-[12px] text-text">{label}</span>
                  </span>
                ))}
                {pick("accent", "Highlight colour", 5, (id, label) => <span className="flex flex-col items-center gap-1"><span className={`swatch accent-${id}`} /><span className="text-[11px]">{label}</span></span>)}
                {pick("legs", "Buy and sell", 2, (id, label) => (
                  <span data-legs={id} className="flex flex-col items-center gap-1">
                    <span className="flex gap-1"><span className="side-key buy">Buy</span><span className="side-key sell">Sell</span></span>
                    <span className="text-[11px] text-muted">{label}</span>
                  </span>
                ))}
                {pick("pnl", "Profit and loss", 3)}
                {pick("tint", "Row colouring", 3)}
                {pick("contrast", "Text contrast", 3)}
              </>
            )}
            {tab === "table" && (
              <>
                {pick("rows", "Row height", 5)}
                {pick("cell", "Table text size", 6)}
                {pick("space", "Column spacing", 3)}
                {pick("lines", "Grid lines", 2)}
                {pick("stripes", "Striped rows", 2)}
                {pick("header", "Column headings", 3)}
                {pick("side", "Buy / Sell mark", 2)}
                {pick("product", "MIS / NRML mark", 2)}
                {pick("flash", "Price change flash", 3)}
                <p className="text-[11.5px] text-muted">To show or hide columns, right-click any column heading. Drag a heading's edge to resize it.</p>
              </>
            )}
            {tab === "text" && (
              <>
                {pick("size", "Size of everything", 6)}
                <FontSelect title="Text font" attr="data-font" sample="Nifty 25800 CE" value={p.font} options={offered("font")} onPick={(id) => save({ ...p, font: id as Prefs["font"] })} />
                <FontSelect title="Number font" attr="data-digits" sample="25,800.50 +1,234" value={p.digits} options={offered("digits")} onPick={(id) => save({ ...p, digits: id as Prefs["digits"] })} />
                {pick("weight", "Text weight", 3)}
              </>
            )}
            {tab === "layout" && (
              <>
                {pick("gap", "Space between panels", 4)}
                {pick("corners", "Corners", 3)}
                {pick("rail", "Side bar", 2)}
                {pick("cash", "Cash in the top bar", 2)}
                {pick("feeds", "Connection status", 2)}
                {pick("statusbar", "Bottom status bar", 2)}
                {pick("motion", "Animations", 2)}
                {pick("cursor", "Mouse pointer", 4)}
              </>
            )}
          </div>
          <footer className="flex shrink-0 items-center gap-2 border-t border-line-strong bg-raised px-3 py-2.5">
            <button type="button" className="btn-ghost" disabled={same(p, START)} title="Back to the usual settings" onClick={() => save(START)}><RotateCcw size={13} aria-hidden />Reset</button>
            <button type="button" className="btn-ghost" disabled={same(p, before)} title="Back to how it was when you opened this" onClick={() => save(before)}><Undo2 size={13} aria-hidden />Undo</button>
            <span className="flex-1" />
            <button type="button" className="btn-primary min-w-[84px]" onClick={() => setOpen(false)}><Check size={13} aria-hidden />Done</button>
          </footer>
        </aside>, document.body)}
    </div>
  );
}
