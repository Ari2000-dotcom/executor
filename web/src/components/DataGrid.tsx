import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Columns3 from "lucide-solid/icons/columns-3";
import { useBox, type Density } from "./density";
import { onScreen, useShown } from "../screen";
import { Empty } from "./ui";
import { useEscape, useOutside } from "../overlay";
import { Keyed } from "../ext";
import FilterMenu, { type Filter } from "./FilterMenu";

export type Col<T> = {
  id: string;
  head: string;
  size: number;
  /** what the column sorts and filters by */
  value?: (r: T) => string | number;
  /** Built once for a row; read `r()` inside the markup so it follows the row. `hidden` names the columns left out. */
  cell: (r: Accessor<T>, hidden: Accessor<Set<string>>) => JSX.Element;
  align?: "right";
  /** the filter offered in the column heading: tick values, or a lowest and highest number */
  filter?: "set" | "range";
  /** the words shown for a value in the tick list */
  word?: (v: string) => string;
  /** stays at the right edge and is never stretched (row buttons) */
  pin?: boolean;
  /** width of the pinned column once its buttons are icons only */
  compact?: number;
  /** may be left out on a narrow window; the lowest number goes first */
  drop?: number;
  /** drawn in the heading in place of its name; given the rows now showing */
  headCell?: (shown: Accessor<T[]>) => JSX.Element;
  /** extra space before it: for a words column that follows figures */
  gap?: boolean;
  /** keeps its colour on a faded row */
  keep?: boolean;
};

/** what each column means, shown when the pointer rests on its heading */
const ABOUT: Record<string, string> = {
  side: "Buy or sell", product: "MIS: intraday · NRML: carry forward · CNC: delivery", instrument: "Contract: underlying, strike, CE or PE",
  expiry: "Expiry date", qty: "Quantity", avg: "Average price", ltp: "Last traded price, live", mtm: "Mark to market: profit or loss on this position",
  chg: "Change of price against your average", sl: "How much of the position a stop loss covers", time: "Time of the last update", type: "Order type",
  price: "Order price", trigger: "Price that triggers a stop loss order", status: "What the exchange says about the order", value: "Traded value",
};

type Sort = { id: string; desc: boolean };
type Sizing = Record<string, number>;
type Saved = { sizing: Sizing; sorting: Sort[]; off?: string[] };
const load = (id: string): Saved => {
  try { return { sizing: {}, sorting: [], ...JSON.parse(localStorage.getItem("grid:" + id) ?? "{}") }; } catch { return { sizing: {}, sorting: [] }; }
};
const MIN = 56;
const sameList = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const fixed = (c: { id: string; pin?: boolean }) => c.pin || c.id === "instrument" || c.id === "pick";
const order = (x: string | number, y: string | number) => (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true }));

/** The one table of the app. Drag a heading's right edge to resize (double-click it to reset),
 *  click a heading to sort, use the funnel to filter. Widths and sort order are remembered. */
export default function DataGrid<T>(props: {
  id: string; rows: T[]; cols: Col<T>[]; rowId: (r: T) => string;
  rowClass?: (r: T) => string; onRowClick?: (r: T) => (() => void) | undefined; rowTitle?: (r: T) => string;
  groupBy?: (r: T) => string; groupHead?: (key: string, rows: Accessor<T[]>) => JSX.Element; groupOrder?: (a: string, b: string) => number;
  subRow?: (r: T) => JSX.Element | null;
  /** totals row: cell content by column id, worked out from the rows now showing */
  footer?: Record<string, (rows: Accessor<T[]>) => JSX.Element>;
  empty: string; density?: Density;
}) {
  const saved = load(props.id);
  const [sizing, setSizing] = createSignal<Sizing>(saved.sizing);
  const [sorting, setSorting] = createSignal<Sort[]>(saved.sorting);
  const [filters, setFilters] = createSignal<Record<string, Filter>>({});
  const [shut, setShut] = createSignal<string[]>([]);
  // columns the user has switched off, and where the list of columns is open
  const [off, setOff] = createSignal<string[]>(saved.off ?? []);
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);
  let menuBox: HTMLDivElement | undefined;
  useOutside(() => !!menu(), () => [menuBox], () => setMenu(null));
  useEscape(() => setMenu(null), () => !!menu());
  const openMenu = (e: MouseEvent & { currentTarget: Element }) => {
    e.preventDefault();
    // a key press has no pointer position, so the list opens under the button instead
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : (({ left, bottom }) => ({ x: left, y: bottom }))(e.currentTarget.getBoundingClientRect());
    setMenu({ x: Math.max(8, Math.min(at.x, window.innerWidth - 220)), y: Math.max(8, Math.min(at.y + 4, window.innerHeight - 320)) });
  };
  createEffect(() => localStorage.setItem("grid:" + props.id, JSON.stringify({ sizing: sizing(), sorting: sorting(), off: off() })));

  const colById = createMemo(() => new Map(props.cols.map((c) => [c.id, c])));

  // Widths depend only on the window, never on what is in the cells. Until a column is resized by hand,
  // spare room is shared equally between the columns.
  const [boxRef, size] = useBox();
  let box!: HTMLDivElement;
  const width = createMemo(() => size().w);
  const custom = () => Object.keys(sizing()).length > 0;
  // A column is never narrower than the widest thing in it, so figures cannot run into the next column.
  // It only ever grows while you watch (a ticking price must not make columns jump); a change of font or size starts over.
  const [need, setNeed] = createSignal<Sizing>({});

  // Short of room, the row buttons drop their words before anything else is hidden.
  const layout = createMemo(() => {
    const offs = off(), sizes = sizing(), needs = need(), w = width();
    const wide = (c: Col<T>) => (c.pin ? c.size : Math.max(sizes[c.id] ?? c.size, needs[c.id] ?? 0));
    const kept = props.cols.filter((c) => !offs.includes(c.id));
    const short = w > 0 && kept.reduce((s, c) => s + wide(c), 0) > w;
    const narrow = (c: Col<T>) => (c.pin && short ? c.compact ?? c.size : wide(c));
    // still too wide: leave out whole columns, least needed first, rather than cut or cover any
    const hidden = new Set<string>();
    if (short) {
      let total = kept.reduce((s, c) => s + narrow(c), 0);
      for (const c of kept.filter((x) => x.drop !== undefined).sort((a, b) => a.drop! - b.drop!)) {
        if (total <= w) break;
        hidden.add(c.id);
        total -= narrow(c);
      }
    }
    const view = kept.filter((c) => !hidden.has(c.id));
    const missing = kept.filter((c) => hidden.has(c.id)).map((c) => c.head);
    offs.forEach((i) => hidden.add(i)); // cells carry what a switched-off column would have said
    const base = view.map(narrow);
    const total = base.reduce((s, x) => s + x, 0);
    const free = !custom() && w > total ? Math.floor((w - total) / view.filter((c) => !c.pin).length) : 0;
    const widths = view.map((c, i) => (c.pin ? base[i] : base[i] + free));
    const used = widths.reduce((s, x) => s + x, 0);
    const pinAt = view.findIndex((c) => c.pin);
    return { view, hidden, missing, widths, used, short, total, spare: Math.max(0, w - used), at: pinAt < 0 ? view.length : pinAt };
  });
  const view = createMemo(() => layout().view, [] as Col<T>[], { equals: sameList });
  const hidden = createMemo(() => layout().hidden, new Set<string>(), { equals: (a, b) => sameList([...a], [...b]) });
  const before = createMemo(() => view().slice(0, layout().at), [] as Col<T>[], { equals: sameList });
  const after = createMemo(() => view().slice(layout().at), [] as Col<T>[], { equals: sameList });
  const widthOf = (c: Col<T>) => `${layout().widths[layout().view.indexOf(c)]}px`;

  const measure = () => {
    const table = box.querySelector("table");
    if (!table || !onScreen(table)) return;
    const cols = view();
    const found: Sizing = {};
    const extra: Sizing = {};
    table.querySelectorAll<HTMLTableRowElement>("thead tr, tbody tr:not(.grp):not(.note):not(.none), tfoot tr").forEach((row) => {
      const at = cols.findIndex((c) => c.pin);
      let n = 0;
      Array.from(row.cells).forEach((td, i) => {
        if (i === (at < 0 ? cols.length : at)) return; // the spare column
        const col = cols[n++];
        const cell = td.firstElementChild as HTMLElement | null;
        if (!col || !cell || !cell.classList.contains("cell")) return;
        const kids = Array.from(cell.children) as HTMLElement[];
        if (!kids.length) return;
        const spot = `${col.id}:${td.tagName}`;
        extra[spot] ??= parseFloat(getComputedStyle(td).paddingLeft) + parseFloat(getComputedStyle(td).paddingRight);
        const w = Math.ceil(kids.reduce((s, k) => s + k.offsetWidth, 0) + 8 * (kids.length - 1) + extra[spot]) + 2;
        found[col.id] = Math.max(found[col.id] ?? 0, w);
      });
    });
    setNeed((old) => {
      const grown = Object.entries(found).filter(([k, w]) => w > (old[k] ?? 0));
      return grown.length ? { ...old, ...Object.fromEntries(grown) } : old;
    });
  };
  // prices tick inside their own cells; look again about once a second, however fast the market is
  let timer = 0;
  const soon = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; measure(); }, 800); };
  const cellsWatch = new MutationObserver(soon);
  const looks = new MutationObserver(() => { setNeed({}); soon(); });
  const setBox = (el: HTMLDivElement) => {
    box = el;
    boxRef(el);
    cellsWatch.observe(el, { subtree: true, childList: true, characterData: true });
    looks.observe(document.documentElement, { attributes: true, attributeFilter: ["data-font", "data-digits", "data-size", "data-weight", "data-cell", "data-space"] });
    document.fonts.ready.then(soon);
  };
  onCleanup(() => { window.clearTimeout(timer); cellsWatch.disconnect(); looks.disconnect(); });
  // a different window width starts the measuring over, so columns hidden on a narrow window come back
  createEffect(on(width, () => setNeed({}), { defer: true }));
  // measured only when the shape of the table changes; figures changing in place are caught by the watcher above
  const shape = createMemo(() => view().map((c) => c.id).join());
  const count = createMemo(() => props.rows.length);
  const visible = useShown();
  createEffect(on([shape, count, width, need, visible], () => queueMicrotask(measure)));

  const startResize = (e: PointerEvent, c: Col<T>) => {
    e.preventDefault(); e.stopPropagation();
    const widths = layout().widths;
    const from = Object.fromEntries(view().map((x, n) => [x.id, widths[n]]));
    const x = e.clientX;
    const move = (m: PointerEvent) => setSizing({ ...from, [c.id]: Math.max(MIN, from[c.id] + m.clientX - x) });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.style.cursor = ""; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    document.body.style.cursor = "col-resize";
  };

  // numbers sort largest first, words from A; a third press puts the table back as it came
  const toggleSort = (c: Col<T>, more: boolean) => {
    const first = props.rows.length ? typeof c.value!(props.rows[0]) !== "string" : false;
    setSorting((list) => {
      const now = list.find((s) => s.id === c.id);
      const next = !now ? { id: c.id, desc: first } : now.desc === first ? { id: c.id, desc: !first } : null;
      const rest = more ? list.filter((s) => s.id !== c.id) : [];
      return next ? [...rest, next] : rest;
    });
  };
  const setFilter = (id: string, v: Filter | undefined) => setFilters((f) => {
    const next = { ...f };
    if (v === undefined) delete next[id]; else next[id] = v;
    return next;
  });

  const model = createMemo(() => {
    const cols = colById();
    let list = props.rows;
    for (const [id, v] of Object.entries(filters())) {
      const c = cols.get(id);
      if (!c?.value) continue;
      list = list.filter((r) => {
        if (c.filter !== "range") return (v as string[]).includes(String(c.value!(r)));
        const n = Number(c.value!(r)), [lo, hi] = v as [string, string];
        return (lo === "" || n >= Number(lo)) && (hi === "" || n <= Number(hi));
      });
    }
    const sorts = sorting().filter((s) => cols.get(s.id)?.value);
    if (!sorts.length) return { list, sorted: false };
    const out = [...list].sort((a, b) => {
      for (const s of sorts) {
        const get = cols.get(s.id)!.value!;
        const d = order(get(a), get(b));
        if (d) return s.desc ? -d : d;
      }
      return 0;
    });
    return { list: out, sorted: true };
  });
  // A sorted table keeps its order while prices move: rows must never jump out from under the pointer.
  // It is sorted afresh when you change the sort or a filter, or when rows come or go.
  let held = { key: "", ids: [] as string[] };
  const shown = createMemo(() => {
    const { list, sorted } = model();
    if (!sorted) { held = { key: "", ids: [] }; return list; }
    const ids = list.map(props.rowId);
    const key = JSON.stringify([sorting(), filters(), [...ids].sort()]);
    if (key !== held.key) held = { key, ids };
    const byId = new Map(list.map((r) => [props.rowId(r), r]));
    return held.ids.map((i) => byId.get(i)!);
  });

  // a row that was not there before arrives with a short wash of light (not on first load, and not when a filter brings it back)
  let seen: Set<string> | null = null;
  const [fresh, setFresh] = createSignal(new Set<string>());
  createEffect(() => {
    if (!props.rows.length) return;
    const first = !seen;
    const known = (seen ??= new Set<string>());
    const arrived = props.rows.map(props.rowId).filter((k) => !known.has(k));
    arrived.forEach((k) => known.add(k));
    if (!first && arrived.length && arrived.length <= 3) {
      setFresh((s) => new Set([...s, ...arrived]));
      window.setTimeout(() => setFresh((s) => new Set([...s].filter((k) => !arrived.includes(k)))), 1800);
    }
  });

  const groups = createMemo(() => {
    const list = shown();
    const by = props.groupBy;
    if (!by) return [{ key: "", rows: list }];
    const m = new Map<string, T[]>();
    for (const r of list) { const k = by(r) || "Other"; const g = m.get(k); if (g) g.push(r); else m.set(k, [r]); }
    const out = [...m.entries()].map(([key, rows]) => ({ key, rows }));
    const sort = props.groupOrder;
    return sort ? out.sort((a, b) => sort(a.key, b.key)) : out;
  });

  const span = () => view().length + 1;
  const noteAt = () => Math.max(0, view().findIndex((c) => c.id === "instrument"));

  /** cells in column order, with the spare space just before the pinned column */
  const Lay = (p: { gap: JSX.Element; children: (c: Col<T>) => JSX.Element }) => (
    <>
      <For each={before()}>{p.children}</For>
      {p.gap}
      <For each={after()}>{p.children}</For>
    </>
  );

  const Row = (p: { row: Accessor<T> }) => {
    const click = createMemo(() => props.onRowClick?.(p.row()));
    const sub = createMemo(() => props.subRow?.(p.row()) ?? null);
    const cls = () => props.rowClass?.(p.row()) ?? "";
    return (
      <>
        <tr data-row={props.rowId(p.row())} class={`${fresh().has(props.rowId(p.row())) ? "fresh" : ""} ${cls()} ${sub() ? "has-note" : ""} ${click() ? "cursor-pointer" : ""}`} title={props.rowTitle?.(p.row())} tabindex={click() ? 0 : undefined}
          onClick={(e) => { if (!(e.target as Element).closest("button, input, label, a, select") && !window.getSelection()?.toString()) click()?.(); }}
          onKeyDown={(e) => { if (click() && e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); click()!(); } }}>
          <Lay gap={<td aria-hidden="true" />}>
            {(c) => <td data-col={c.id} class={`${c.pin ? "pin" : ""} ${c.gap ? "gap" : ""} ${c.keep ? "keep" : ""}`}><div class={`cell ${c.align === "right" ? "right num" : ""}`}>{c.cell(p.row, hidden)}</div></td>}
          </Lay>
        </tr>
        <Show when={sub()}>
          <tr class={`note ${cls()}`}>{noteAt() > 0 && <td colspan={noteAt()} />}<td colspan={span() - noteAt()} class="keep">{sub()}</td></tr>
        </Show>
      </>
    );
  };

  return (
    <div ref={setBox} class="overflow-x-auto">
      <table class={`grid-t ${layout().short ? "short" : ""} ${layout().total > width() ? "over" : ""}`} data-d={props.density ?? "roomy"} style={{ width: Math.max(layout().used, width()) ? `${Math.max(layout().used, width())}px` : "100%" }}>
        <colgroup><Lay gap={<col style={{ width: `${layout().spare}px` }} />}>{(c) => <col style={{ width: widthOf(c) }} />}</Lay></colgroup>
        <thead onContextMenu={openMenu}>
          <tr>
            <Lay gap={<th aria-hidden="true" />}>
              {(c) => {
                const dir = () => sorting().find((s) => s.id === c.id);
                return (
                  <th class={`${c.pin ? "pin" : ""} ${c.gap ? "gap" : ""}`} aria-sort={dir() ? (dir()!.desc ? "descending" : "ascending") : undefined}>
                    <div class={`cell ${c.align === "right" ? "right" : ""}`}>
                      {c.pin && <button type="button" class="col-btn" title="Choose columns" aria-label="Choose columns" onClick={openMenu}><Columns3 size={13} /></button>}
                      <Show when={c.pin && layout().missing.length > 0}><span class="count quiet" title={`Hidden to fit this window: ${layout().missing.join(", ")}\nWiden the window to see them`}>+{layout().missing.length}</span></Show>
                      {c.headCell ? c.headCell(shown) : c.value ? (
                        <button type="button" class="th-sort" onClick={(e) => toggleSort(c, e.shiftKey)} title={`${ABOUT[c.id] ?? c.head}\nClick to sort · drag the edge to resize`}>
                          <span class="truncate">{c.head}</span>
                          <Show when={dir()}>{dir()!.desc ? <ArrowDown size={12} class="shrink-0 text-bright" /> : <ArrowUp size={12} class="shrink-0 text-bright" />}</Show>
                        </button>
                      ) : <span class="truncate">{c.head}</span>}
                      {c.filter && <FilterMenu head={c.head} kind={c.filter} word={c.word} rows={props.rows} value={c.value!} current={filters()[c.id]} onSet={(v) => setFilter(c.id, v)} />}
                    </div>
                    {!c.pin && <span class="grip" onPointerDown={(e) => startResize(e, c)} onDblClick={() => setSizing({})} title="Drag to resize. Double-click to reset" />}
                  </th>
                );
              }}
            </Lay>
          </tr>
        </thead>
        <tbody>
          <Show when={!shown().length}><tr class="none"><td colspan={span()}><Empty>{Object.keys(filters()).length ? "No rows match the column filters." : props.empty}</Empty></td></tr></Show>
          <Keyed each={groups()} by={(g) => g.key}>
            {(g, key) => (
              <>
                <Show when={props.groupBy && shown().length > 0}>
                  <tr class="grp">
                    <td colspan={span()}>
                      <button type="button" class="grp-btn" aria-expanded={!shut().includes(key)} onClick={() => setShut((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]))}>
                        <ChevronDown size={14} />{props.groupHead ? props.groupHead(key, () => g().rows) : key}
                      </button>
                    </td>
                  </tr>
                </Show>
                <Show when={!(props.groupBy && shut().includes(key))}>
                  <Keyed each={g().rows} by={props.rowId}>{(row) => <Row row={row} />}</Keyed>
                </Show>
              </>
            )}
          </Keyed>
        </tbody>
        <Show when={props.footer && shown().length > 0}>
          <tfoot>
            <tr><Lay gap={<td aria-hidden="true" />}>{(c) => <td data-col={c.id} class={c.pin ? "pin" : ""}><div class={`cell ${c.align === "right" ? "right num" : ""}`}>{props.footer![c.id]?.(shown)}</div></td>}</Lay></tr>
          </tfoot>
        </Show>
      </table>
      <Show when={menu()}>
        <Portal>
          <div ref={menuBox} class="column-menu panel !border-line-strong p-2 text-[13px] text-text shadow-pop" style={{ left: `${menu()!.x}px`, top: `${menu()!.y}px` }}>
            <div class="px-1.5 pb-1.5 text-[12px] font-semibold text-bright">Columns</div>
            <For each={props.cols.filter((c) => !fixed(c))}>
              {(c) => (
                <label class="flex h-[26px] cursor-pointer items-center gap-2 rounded-sm px-1.5 hover:bg-hover">
                  <input type="checkbox" checked={!off().includes(c.id)} onChange={() => setOff((o) => (o.includes(c.id) ? o.filter((x) => x !== c.id) : [...o, c.id]))} />
                  <span class="whitespace-nowrap">{c.head}</span>
                </label>
              )}
            </For>
            <div class="mt-1.5 flex gap-2 border-t border-line pt-2">
              <button type="button" class="link px-1.5 text-[12px]" onClick={() => setOff([])}>Show all</button>
              <button type="button" class="link ml-auto px-1.5 text-[12px]" onClick={() => { setOff([]); setSizing({}); setSorting([]); }}>Reset table</button>
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  );
}
