import { createEffect, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import Bookmark from "lucide-solid/icons/bookmark";
import Check from "lucide-solid/icons/check";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Palette from "lucide-solid/icons/palette";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Table2 from "lucide-solid/icons/table-2";
import Type from "lucide-solid/icons/type";
import Undo2 from "lucide-solid/icons/undo-2";
import X from "lucide-solid/icons/x";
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
  const [open, setOpen] = createSignal(false);
  const [tab, setTab] = createSignal<Tab>("presets");
  const [p, setP] = createSignal(loadPrefs());
  const [before, setBefore] = createSignal(p()); // as it was when the panel was opened, for Undo
  const [mine, setMine] = createSignal(loadMine());
  useEscape(() => setOpen(false), open);
  useOnlySidePanel("appearance", open, () => setOpen(false));
  // pop-ups step aside, so they never cover the Done button
  createEffect(() => {
    if (!open()) return;
    document.documentElement.dataset.side = "appearance";
    onCleanup(() => { delete document.documentElement.dataset.side; });
  });
  const save = (next: Prefs) => { setP(() => next); savePrefs(next); };

  /** one setting as a grid of buttons; `look` draws what each choice looks like */
  const pick = <K extends keyof Prefs>(k: K, title: string, columns: number, look?: (id: Prefs[K], label: string) => JSX.Element) => (
    <section>
      <h3 class="label">{title}</h3>
      <div class="grid gap-1.5" style={{ "grid-template-columns": `repeat(${columns}, minmax(0, 1fr))` }}>
        <For each={CHOICES[k] as unknown as [Prefs[K], string][]}>
          {([id, label]) => (
            <button type="button" aria-pressed={p()[k] === id} class="choice" onClick={() => save({ ...p(), [k]: id })}>
              {look ? look(id, label) : label}
              <Show when={p()[k] === id}><Check size={11} class="tick" /></Show>
            </button>
          )}
        </For>
      </div>
    </section>
  );

  const Preset = (props: { name: string; about: string; next: Prefs }) => (
    <button type="button" aria-pressed={same(p(), props.next)} class="choice !flex-col !items-start !gap-0.5 !px-2.5 !py-2 text-left" onClick={() => save(props.next)}>
      <span class="text-[13px] font-semibold text-bright">{props.name}</span>
      <span class="text-[11.5px] leading-snug text-muted">{props.about}</span>
      <Show when={same(p(), props.next)}><Check size={11} class="tick" /></Show>
    </button>
  );

  return (
    <div class="flex items-center">
      <button type="button" class="icon-btn" aria-expanded={open()} title="Appearance" aria-label="Appearance" onClick={() => { if (!open()) setBefore(() => p()); setOpen((o) => !o); }}>
        <SlidersHorizontal size={15} />
      </button>
      <Show when={open()}>
        <Portal>
          <aside role="dialog" aria-label="Appearance" class="pop fixed bottom-0 right-0 top-0 z-50 flex w-[372px] max-w-[94vw] flex-col border-l border-line-strong bg-panel text-[13px] text-text shadow-pop">
            <header class="flex h-11 shrink-0 items-center gap-2 border-b border-line-strong bg-raised pl-3 pr-2">
              <SlidersHorizontal size={15} class="text-muted" />
              <h2 class="flex-1 text-[14px] text-bright">Appearance</h2>
              <button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => setOpen(false)}><X size={16} /></button>
            </header>
            <div class="appear-tabs" role="tablist">
              <For each={TABS}>{(t) => <button type="button" role="tab" aria-selected={tab() === t.id} onClick={() => setTab(t.id)}><Dynamic component={t.icon} size={15} />{t.label}</button>}</For>
            </div>
            <div class="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
              <Show when={tab() === "presets"}>
                <div class="grid grid-cols-2 gap-1.5"><For each={PRESETS}>{(x) => <Preset name={x.name} about={x.about} next={{ ...START, ...x.set }} />}</For></div>
                <section>
                  <h3 class="label">My layout</h3>
                  <div class="grid grid-cols-2 gap-1.5">
                    <Show when={mine()} fallback={<p class="self-center text-[12px] text-muted">Nothing saved yet.</p>}><Preset name="My layout" about="What you saved" next={mine()!} /></Show>
                    <button type="button" class="btn-ghost !h-auto min-h-[40px]" onClick={() => { const now = p(); saveMine(now); setMine(() => now); }}><Bookmark size={13} />{mine() ? "Save over it" : "Save this one"}</button>
                  </div>
                </section>
              </Show>
              <Show when={tab() === "colours"}>
                {pick("theme", "Theme", 3, (id, label) => (
                  <span data-theme={id} class="flex w-full items-center gap-1.5 rounded-sm bg-panel px-1.5 py-1 text-left">
                    <span class="h-2.5 w-2.5 shrink-0 rounded-sm bg-buy" /><span class="truncate text-[12px] text-text">{label}</span>
                  </span>
                ))}
                {pick("accent", "Highlight colour", 5, (id, label) => <span class="flex flex-col items-center gap-1"><span class={`swatch accent-${id}`} /><span class="text-[11px]">{label}</span></span>)}
                {pick("legs", "Buy and sell", 2, (id, label) => (
                  <span data-legs={id} class="flex flex-col items-center gap-1">
                    <span class="flex gap-1"><span class="side-key buy">Buy</span><span class="side-key sell">Sell</span></span>
                    <span class="text-[11px] text-muted">{label}</span>
                  </span>
                ))}
                {pick("pnl", "Profit and loss", 3)}
                {pick("tint", "Row colouring", 3)}
                {pick("contrast", "Text contrast", 3)}
              </Show>
              <Show when={tab() === "table"}>
                {pick("rows", "Row height", 5)}
                {pick("cell", "Table text size", 6)}
                {pick("space", "Column spacing", 3)}
                {pick("lines", "Grid lines", 2)}
                {pick("stripes", "Striped rows", 2)}
                {pick("header", "Column headings", 3)}
                {pick("side", "Buy / Sell mark", 2)}
                {pick("product", "MIS / NRML mark", 2)}
                {pick("flash", "Price change flash", 3)}
                <p class="text-[11.5px] text-muted">To show or hide columns, right-click any column heading. Drag a heading's edge to resize it.</p>
              </Show>
              <Show when={tab() === "text"}>
                {pick("size", "Size of everything", 6)}
                <FontSelect title="Text font" attr="data-font" sample="Nifty 25800 CE" value={p().font} options={offered("font")} onPick={(id) => save({ ...p(), font: id as Prefs["font"] })} />
                <FontSelect title="Number font" attr="data-digits" sample="25,800.50 +1,234" value={p().digits} options={offered("digits")} onPick={(id) => save({ ...p(), digits: id as Prefs["digits"] })} />
                {pick("weight", "Text weight", 3)}
              </Show>
              <Show when={tab() === "layout"}>
                {pick("gap", "Space between panels", 4)}
                {pick("corners", "Corners", 3)}
                {pick("rail", "Side bar", 2)}
                {pick("cash", "Cash in the top bar", 2)}
                {pick("feeds", "Connection status", 2)}
                {pick("statusbar", "Bottom status bar", 2)}
                {pick("motion", "Animations", 2)}
                {pick("cursor", "Mouse pointer", 4)}
              </Show>
            </div>
            <footer class="flex shrink-0 items-center gap-2 border-t border-line-strong bg-raised px-3 py-2.5">
              <button type="button" class="btn-ghost" disabled={same(p(), START)} title="Back to the usual settings" onClick={() => save(START)}><RotateCcw size={13} />Reset</button>
              <button type="button" class="btn-ghost" disabled={same(p(), before())} title="Back to how it was when you opened this" onClick={() => save(before())}><Undo2 size={13} />Undo</button>
              <span class="flex-1" />
              <button type="button" class="btn-primary min-w-[84px]" onClick={() => setOpen(false)}><Check size={13} />Done</button>
            </footer>
          </aside>
        </Portal>
      </Show>
    </div>
  );
}
