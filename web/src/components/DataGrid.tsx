import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  getCoreRowModel, getFilteredRowModel, getSortedRowModel, useReactTable,
  type Column, type ColumnDef, type ColumnFiltersState, type ColumnSizingState, type RowData, type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronDown, Columns3, Funnel } from "lucide-react";
import { useBox, type Density } from "./density";
import { onScreen, useShown } from "../screen";
import { Empty } from "./ui";
import { useEscape } from "../overlay";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    align?: "right";
    /** the filter offered in the column heading: tick values, or a lowest and highest number */
    filter?: "set" | "range";
    /** the words shown for a value in the tick list */
    word?: (v: string) => string;
    /** stays at the right edge and is never stretched (row buttons) */
    pin?: boolean;
  }
}

export type Col<T> = {
  id: string;
  head: string;
  size: number;
  /** what the column sorts and filters by */
  value?: (r: T) => string | number;
  /** `hidden` names the columns left out, so a cell can carry what must not be lost */
  cell: (r: T, hidden: Set<string>) => ReactNode;
  align?: "right";
  filter?: "set" | "range";
  word?: (v: string) => string;
  pin?: boolean;
  /** width of the pinned column once its buttons are icons only */
  compact?: number;
  /** may be left out on a narrow window; the lowest number goes first */
  drop?: number;
  /** drawn in the heading in place of its name; given the rows now showing */
  headCell?: (shown: T[]) => ReactNode;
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

type Saved = { sizing: ColumnSizingState; sorting: SortingState; off?: string[] };
const load = (id: string): Saved => {
  try { return { sizing: {}, sorting: [], ...JSON.parse(localStorage.getItem("grid:" + id) ?? "{}") }; } catch { return { sizing: {}, sorting: [] }; }
};
const MIN = 56;

/** The one table of the app. Drag a heading's right edge to resize (double-click it to reset),
 *  click a heading to sort, use the funnel to filter. Widths and sort order are remembered. */
export default function DataGrid<T>({ id, rows, cols, rowId, rowClass, onRowClick, rowTitle, groupBy, groupHead, groupOrder, subRow, footer, empty, density = "roomy" }: {
  id: string; rows: T[]; cols: Col<T>[]; rowId: (r: T) => string;
  rowClass?: (r: T) => string; onRowClick?: (r: T) => (() => void) | undefined; rowTitle?: (r: T) => string;
  groupBy?: (r: T) => string; groupHead?: (key: string, rows: T[]) => ReactNode; groupOrder?: (a: string, b: string) => number; subRow?: (r: T) => ReactNode;
  /** totals row: cell content by column id, worked out from the rows now showing */
  footer?: (rows: T[]) => Record<string, ReactNode>;
  empty: string; density?: Density;
}) {
  const [saved] = useState(() => load(id));
  const [sizing, setSizing] = useState<ColumnSizingState>(saved.sizing);
  const [sorting, setSorting] = useState<SortingState>(saved.sorting);
  const [filters, setFilters] = useState<ColumnFiltersState>([]);
  const [shut, setShut] = useState<string[]>([]);
  // columns the user has switched off, and where the list of columns is open
  const [off, setOff] = useState<string[]>(saved.off ?? []);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const fixed = (c: Col<T>) => c.pin || c.id === "instrument" || c.id === "pick";
  useEffect(() => {
    if (!menu) return;
    const down = (e: MouseEvent) => { if (!menuBox.current?.contains(e.target as Node)) setMenu(null); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [menu]);
  useEscape(() => setMenu(null), !!menu);
  const openMenu = (e: { preventDefault: () => void; clientX: number; clientY: number; currentTarget: Element }) => {
    e.preventDefault();
    // a key press has no pointer position, so the list opens under the button instead
    const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : (({ left, bottom }) => ({ x: left, y: bottom }))(e.currentTarget.getBoundingClientRect());
    setMenu({ x: Math.max(8, Math.min(at.x, window.innerWidth - 220)), y: Math.max(8, Math.min(at.y + 4, window.innerHeight - 320)) });
  };
  useEffect(() => { localStorage.setItem("grid:" + id, JSON.stringify({ sizing, sorting, off })); }, [id, sizing, sorting, off]);

  const defs = useMemo<ColumnDef<T>[]>(() => cols.map((c) => ({
    id: c.id,
    accessorFn: (r: T) => c.value?.(r) ?? "",
    size: c.size,
    enableSorting: !!c.value,
    sortingFn: (a, b, colId) => {
      const x = a.getValue<string | number>(colId), y = b.getValue<string | number>(colId);
      return typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
    },
    filterFn: c.filter === "range"
      ? (row, colId, v: [string, string]) => {
        const n = Number(row.getValue(colId));
        return (v[0] === "" || n >= Number(v[0])) && (v[1] === "" || n <= Number(v[1]));
      }
      : (row, colId, v: string[]) => v.includes(String(row.getValue(colId))),
    meta: { align: c.align, filter: c.filter, word: c.word, pin: c.pin },
  })), [cols]);

  const table = useReactTable({
    data: rows, columns: defs, getRowId: rowId,
    state: { sorting, columnFilters: filters, columnSizing: sizing },
    onSortingChange: setSorting, onColumnFiltersChange: setFilters,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getFilteredRowModel: getFilteredRowModel(),
  });

  // Widths depend only on the window, never on what is in the cells. Until a column is resized by hand,
  // spare room is shared equally between the columns.
  const [box, size] = useBox<HTMLDivElement>();
  const custom = Object.keys(sizing).length > 0;
  // A column is never narrower than the widest thing in it, so figures cannot run into the next column.
  // It only ever grows while you watch (a ticking price must not make columns jump); a change of font or size starts over.
  const [need, setNeed] = useState<Record<string, number>>({});
  const order = useRef(cols);
  const measure = useCallback(() => {
    const table = box.current?.querySelector("table");
    if (!table || !onScreen(table)) return;
    const found: Record<string, number> = {};
    const extra: Record<string, number> = {};
    table.querySelectorAll<HTMLTableRowElement>("thead tr, tbody tr:not(.grp):not(.note):not(.none), tfoot tr").forEach((row) => {
      const at = order.current.findIndex((c) => c.pin);
      let n = 0;
      Array.from(row.cells).forEach((td, i) => {
        if (i === (at < 0 ? order.current.length : at)) return; // the spare column
        const col = order.current[n++];
        const cell = td.firstElementChild as HTMLElement | null;
        if (!col || !cell || !cell.classList.contains("cell")) return;
        const kids = Array.from(cell.children) as HTMLElement[];
        if (!kids.length) return;
        const spot = `${col.id}:${td.tagName}`;
        extra[spot] ??= parseFloat(getComputedStyle(td).paddingLeft) + parseFloat(getComputedStyle(td).paddingRight);
        const width = Math.ceil(kids.reduce((s, k) => s + k.offsetWidth, 0) + 8 * (kids.length - 1) + extra[spot]) + 2;
        found[col.id] = Math.max(found[col.id] ?? 0, width);
      });
    });
    setNeed((old) => {
      const grown = Object.entries(found).filter(([k, w]) => w > (old[k] ?? 0));
      return grown.length ? { ...old, ...Object.fromEntries(grown) } : old;
    });
  }, [box]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // prices tick inside their own cells, without redrawing the table
    // about once a second, however fast the market is
    let timer = 0;
    const soon = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; measure(); }, 800); };
    const cells = new MutationObserver(soon);
    cells.observe(el, { subtree: true, childList: true, characterData: true });
    const looks = new MutationObserver(() => { setNeed({}); soon(); });
    looks.observe(document.documentElement, { attributes: true, attributeFilter: ["data-font", "data-digits", "data-size", "data-weight", "data-cell", "data-space"] });
    document.fonts.ready.then(soon);
    return () => { window.clearTimeout(timer); cells.disconnect(); looks.disconnect(); };
  }, [box, measure]);
  // a different window width starts the measuring over, so columns hidden on a narrow window come back
  const wasWide = useRef(size.w);
  useLayoutEffect(() => { if (wasWide.current !== size.w) { wasWide.current = size.w; setNeed({}); } }, [size.w]);
  // Short of room, the row buttons drop their words before anything else is hidden.
  const wide = (c: Col<T>) => (c.pin ? c.size : Math.max(sizing[c.id] ?? c.size, need[c.id] ?? 0));
  const kept = cols.filter((c) => !off.includes(c.id));
  const short = size.w > 0 && kept.reduce((s, c) => s + wide(c), 0) > size.w;
  const narrow = (c: Col<T>) => (c.pin && short ? c.compact ?? c.size : wide(c));
  // still too wide: leave out whole columns, least needed first, rather than cut or cover any
  const hidden = new Set<string>();
  if (short) {
    let width = kept.reduce((s, c) => s + narrow(c), 0);
    for (const c of kept.filter((x) => x.drop !== undefined).sort((a, b) => a.drop! - b.drop!)) {
      if (width <= size.w) break;
      hidden.add(c.id);
      width -= narrow(c);
    }
  }
  const view = kept.filter((c) => !hidden.has(c.id));
  off.forEach((i) => hidden.add(i)); // cells carry what a switched-off column would have said
  order.current = view;
  // measured only when the shape of the table changes; figures changing in place are caught by the watcher above
  const shape = view.map((c) => c.id).join();
  // React runs this again when a hidden screen comes back; an unchanged table is left alone
  const measured = useRef<unknown[]>([]);
  const visible = useShown();
  useLayoutEffect(() => {
    const now = [shape, rows.length, size.w, need];
    if (now.every((v, i) => v === measured.current[i])) return;
    if (!onScreen(box.current)) return;
    measured.current = now;
    measure();
  }, [box, measure, shape, rows.length, size.w, need, visible]);
  const base = view.map(narrow);
  const total = base.reduce((s, w) => s + w, 0);
  const free = !custom && size.w > total ? Math.floor((size.w - total) / view.filter((c) => !c.pin).length) : 0;
  const widths = view.map((c, i) => (c.pin ? base[i] : base[i] + free));
  const used = widths.reduce((s, w) => s + w, 0);
  const spare = Math.max(0, size.w - used);
  const pinAt = view.findIndex((c) => c.pin);
  const at = pinAt < 0 ? view.length : pinAt;

  const startResize = (e: RPointerEvent, i: number) => {
    e.preventDefault(); e.stopPropagation();
    const from = Object.fromEntries(view.map((c, n) => [c.id, widths[n]]));
    const x = e.clientX;
    const move = (m: PointerEvent) => setSizing({ ...from, [view[i].id]: Math.max(MIN, from[view[i].id] + m.clientX - x) });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.style.cursor = ""; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    document.body.style.cursor = "col-resize";
  };

  // A sorted table keeps its order while prices move: rows must never jump out from under the pointer.
  // It is sorted afresh when you change the sort or a filter, or when rows come or go.
  const model = table.getRowModel().rows;
  const held = useRef({ key: "", ids: [] as string[] });
  const key = sorting.length ? JSON.stringify([sorting, filters, model.map((r) => r.id).sort()]) : "";
  if (key !== held.current.key) held.current = { key, ids: model.map((r) => r.id) };
  const byId = new Map(model.map((r) => [r.id, r.original]));
  const shown = sorting.length ? held.current.ids.map((i) => byId.get(i)!) : model.map((r) => r.original);
  // a row that was not there before arrives with a short wash of light (not on first load, and not when a filter brings it back)
  const seen = useRef<Set<string> | null>(null);
  const fresh = useRef(new Set<string>());
  useEffect(() => {
    if (!rows.length) return;
    const first = !seen.current;
    seen.current ??= new Set();
    const arrived = rows.map(rowId).filter((k) => !seen.current!.has(k));
    arrived.forEach((k) => seen.current!.add(k));
    if (!first && arrived.length <= 3) for (const k of arrived) { fresh.current.add(k); window.setTimeout(() => fresh.current.delete(k), 1800); }
  }, [rows, rowId]);
  const groups = useMemo(() => {
    if (!groupBy) return [{ key: "", rows: shown }];
    const m = new Map<string, T[]>();
    for (const r of shown) { const k = groupBy(r) || "Other"; m.set(k, [...(m.get(k) ?? []), r]); }
    const out = [...m.entries()].map(([key, rs]) => ({ key, rows: rs }));
    return groupOrder ? out.sort((a, b) => groupOrder(a.key, b.key)) : out;
  }, [shown, groupBy, groupOrder]);

  const span = view.length + 1;
  const noteAt = Math.max(0, view.findIndex((c) => c.id === "instrument"));
  const foot = footer?.(shown);
  /** cells in column order, with the spare space just before the pinned column */
  const lay = <X,>(make: (c: Col<T>, i: number) => X, gap: X) => {
    const out = view.map(make);
    out.splice(at, 0, gap);
    return out;
  };

  const missing = kept.filter((c) => hidden.has(c.id)).map((c) => c.head);

  return (
    <div ref={box} className="overflow-x-auto">
      <table className={`grid-t ${short ? "short" : ""} ${total > size.w ? "over" : ""}`} data-d={density} style={{ width: Math.max(used, size.w) || "100%" }}>
        <colgroup>{lay((c, i) => <col key={c.id} style={{ width: widths[i] }} />, <col key="spare" style={{ width: spare }} />)}</colgroup>
        <thead onContextMenu={openMenu}>
          <tr>
            {lay((c, i) => {
              const col = table.getColumn(c.id)!;
              const dir = col.getIsSorted();
              const Icon = dir === "asc" ? ArrowUp : ArrowDown;
              return (
                <th key={c.id} className={`${c.pin ? "pin" : ""} ${c.gap ? "gap" : ""}`} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined}>
                  <div className={`cell ${c.align === "right" ? "right" : ""}`}>
                    {c.pin && <button type="button" className="col-btn" title="Choose columns" aria-label="Choose columns" onClick={openMenu}><Columns3 size={13} aria-hidden /></button>}
                    {c.pin && missing.length > 0 && <span className="count quiet" title={`Hidden to fit this window: ${missing.join(", ")}\nWiden the window to see them`}>+{missing.length}</span>}
                    {c.headCell ? c.headCell(shown) : c.value ? (
                      <button type="button" className="th-sort" onClick={col.getToggleSortingHandler()} title={`${ABOUT[c.id] ?? c.head}\nClick to sort · drag the edge to resize`}>
                        <span className="truncate">{c.head}</span>{dir && <Icon size={12} aria-hidden className="shrink-0 text-bright" />}
                      </button>
                    ) : <span className="truncate">{c.head}</span>}
                    {c.filter && <FilterMenu column={col} head={c.head} rows={rows} value={c.value!} />}
                  </div>
                  {!c.pin && <span className="grip" onPointerDown={(e) => startResize(e, i)} onDoubleClick={() => setSizing({})} title="Drag to resize. Double-click to reset" />}
                </th>
              );
            }, <th key="spare" aria-hidden />)}
          </tr>
        </thead>
        <tbody>
          {!shown.length && <tr className="none"><td colSpan={span}><Empty>{filters.length ? "No rows match the column filters." : empty}</Empty></td></tr>}
          {groups.map((g) => (
            <Fragment key={g.key}>
              {groupBy && shown.length > 0 && (
                <tr className="grp">
                  <td colSpan={span}>
                    <button type="button" className="grp-btn" aria-expanded={!shut.includes(g.key)} onClick={() => setShut((s) => (s.includes(g.key) ? s.filter((k) => k !== g.key) : [...s, g.key]))}>
                      <ChevronDown size={14} aria-hidden />{groupHead?.(g.key, g.rows) ?? g.key}
                    </button>
                  </td>
                </tr>
              )}
              {!(groupBy && shut.includes(g.key)) && g.rows.map((r) => {
                const click = onRowClick?.(r);
                const sub = subRow?.(r);
                return (
                  <Fragment key={rowId(r)}>
                    <tr data-row={rowId(r)} className={`${fresh.current.has(rowId(r)) ? "fresh" : ""} ${rowClass?.(r) ?? ""} ${sub ? "has-note" : ""} ${click ? "cursor-pointer" : ""}`} title={rowTitle?.(r)} tabIndex={click ? 0 : undefined}
                      onClick={click && ((e) => { if (!(e.target as Element).closest("button, input, label, a, select") && !window.getSelection()?.toString()) click(); })}
                      onKeyDown={click && ((e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); click(); } })}>
                      {lay((c) => <td key={c.id} data-col={c.id} className={`${c.pin ? "pin" : ""} ${c.gap ? "gap" : ""} ${c.keep ? "keep" : ""}`}><div className={`cell ${c.align === "right" ? "right num" : ""}`}>{c.cell(r, hidden)}</div></td>, <td key="spare" aria-hidden />)}
                    </tr>
                    {sub && <tr className={`note ${rowClass?.(r) ?? ""}`}>{noteAt > 0 && <td colSpan={noteAt} />}<td colSpan={span - noteAt} className="keep">{sub}</td></tr>}
                  </Fragment>
                );
              })}
            </Fragment>
          ))}
        </tbody>
        {foot && shown.length > 0 && (
          <tfoot>
            <tr>{lay((c) => <td key={c.id} data-col={c.id} className={c.pin ? "pin" : ""}><div className={`cell ${c.align === "right" ? "right num" : ""}`}>{foot[c.id]}</div></td>, <td key="spare" aria-hidden />)}</tr>
          </tfoot>
        )}
      </table>
      {menu && createPortal(
        <div ref={menuBox} className="column-menu panel !border-line-strong p-2 text-[13px] text-text shadow-pop" style={{ left: menu.x, top: menu.y }}>
          <div className="px-1.5 pb-1.5 text-[12px] font-semibold text-bright">Columns</div>
          {cols.filter((c) => !fixed(c)).map((c) => (
            <label key={c.id} className="flex h-[26px] cursor-pointer items-center gap-2 rounded-sm px-1.5 hover:bg-hover">
              <input type="checkbox" checked={!off.includes(c.id)} onChange={() => setOff((o) => (o.includes(c.id) ? o.filter((x) => x !== c.id) : [...o, c.id]))} />
              <span className="whitespace-nowrap">{c.head}</span>
            </label>
          ))}
          <div className="mt-1.5 flex gap-2 border-t border-line pt-2">
            <button type="button" className="link px-1.5 text-[12px]" onClick={() => setOff([])}>Show all</button>
            <button type="button" className="link ml-auto px-1.5 text-[12px]" onClick={() => { setOff([]); setSizing({}); setSorting([]); }}>Reset table</button>
          </div>
        </div>, document.body)}
    </div>
  );
}

function FilterMenu<T>({ column, head, rows, value }: { column: Column<T>; head: string; rows: T[]; value: (r: T) => string | number }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const meta = column.columnDef.meta;
  const active = column.getFilterValue() !== undefined;

  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) setAt(null); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [at]);
  useEscape(() => setAt(null), !!at);
  // keep the menu inside the window
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) el.style.left = `${window.innerWidth - r.width - 8}px`;
  }, [at]);

  const open = () => { const r = btn.current!.getBoundingClientRect(); setAt(at ? null : { x: r.left, y: r.bottom + 6 }); };
  const options = [...new Set(rows.map((r) => String(value(r))))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const chosen = (column.getFilterValue() as string[] | undefined) ?? options;
  const toggle = (v: string) => {
    const next = chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v];
    column.setFilterValue(next.length === options.length ? undefined : next);
  };
  const range = (column.getFilterValue() as [string, string] | undefined) ?? ["", ""];
  const setRange = (i: 0 | 1, v: string) => {
    const next: [string, string] = [...range];
    next[i] = v;
    column.setFilterValue(next[0] === "" && next[1] === "" ? undefined : next);
  };

  return (
    <>
      <button ref={btn} type="button" className={`th-filter ${active ? "on" : ""}`} aria-label={`Filter ${head}`} title={`Filter by ${head.toLowerCase()}`} aria-expanded={!!at} onClick={open}>
        <Funnel size={11} aria-hidden fill={active ? "currentColor" : "none"} />
      </button>
      {at && createPortal(
        <div ref={menu} className="panel fixed z-50 min-w-[180px] !border-line-strong p-2 text-[13px] text-text shadow-pop" style={{ left: at.x, top: at.y }}>
          {meta?.filter === "range" ? (
            <div className="space-y-2">
              <input className="input num !h-[30px]" inputMode="decimal" placeholder="At least" aria-label={`${head} at least`} autoFocus value={range[0]} onChange={(e) => setRange(0, e.target.value)} />
              <input className="input num !h-[30px]" inputMode="decimal" placeholder="At most" aria-label={`${head} at most`} value={range[1]} onChange={(e) => setRange(1, e.target.value)} />
            </div>
          ) : (
            <div className="max-h-[260px] overflow-y-auto">
              {options.map((v) => (
                <label key={v} className="flex h-[28px] cursor-pointer items-center gap-2 rounded-sm px-1.5 hover:bg-hover">
                  <input type="checkbox" checked={chosen.includes(v)} onChange={() => toggle(v)} />
                  <span className="whitespace-nowrap">{meta?.word?.(v) ?? v}</span>
                </label>
              ))}
            </div>
          )}
          <button type="button" className="link mt-2 px-1.5 text-[12px] disabled:opacity-40" disabled={!active} onClick={() => column.setFilterValue(undefined)}>Clear filter</button>
        </div>, document.body)}
    </>
  );
}
