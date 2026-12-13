// Every open position of every account with the state of its stop loss, worst first. The server keeps checking
// whether or not this page is open.
import { createMemo, createSignal, For, Show } from "solid-js";
import ShieldCheck from "lucide-solid/icons/shield-check";
import { units } from "../api";
import { useScreener } from "../hooks";
import { screenRows, unchecked, type ScreenRow } from "../screener";
import DataGrid, { type Col } from "../components/DataGrid";
import { instrumentKey, Name } from "../components/InstrumentCell";

const tone = (r: ScreenRow) => (r.rank === 0 ? "over" : r.rank === 1 ? "none" : "ok");

const COLS: Col<ScreenRow>[] = [
  { id: "account", head: "Account", size: 130, value: (r) => r.label, filter: "set", cell: (r) => <span class="truncate font-medium text-bright">{r().label}</span> },
  { id: "instrument", head: "Instrument", size: 210, value: (r) => (r.position ? instrumentKey(r.position) : r.symbol),
    cell: (r) => <Show when={r().position} fallback={<span>{r().symbol}</span>}><Name row={r().position!} /><span class="text-[11px] text-muted">{r().position!._expiry?.slice(0, 5)}</span></Show> },
  { id: "qty", head: "Qty", size: 80, align: "right", value: (r) => r.position?.net ?? 0,
    cell: (r) => <Show when={r().position} fallback={<span class="text-muted">-</span>}><span class={r().position!.net > 0 ? "text-buy" : "text-sell"}>{r().position!.net > 0 ? "+" : ""}{units(r().position!.net)}</span></Show> },
  { id: "sl", head: "Stop loss qty", size: 100, align: "right", value: (r) => r.position?.sl_qty ?? 0, cell: (r) => <span class="num">{r().position ? units(r().position!.sl_qty) : "-"}</span> },
  { id: "cover", head: "Status", size: 180, value: (r) => r.cover, filter: "set", cell: (r) => <span class={`chip ${tone(r())}`}>{r().cover}</span> },
  { id: "detail", head: "What it means", size: 320, drop: 1, value: (r) => r.detail, cell: (r) => <span class="truncate text-muted" title={r().detail}>{r().detail}</span> },
];

export default function ScreenerPage() {
  const q = useScreener();
  const [only, setOnly] = createSignal(false);
  const all = createMemo(() => screenRows(q.data ?? []));
  const rows = createMemo(() => (only() ? all().filter((r) => r.rank < 2) : all()));
  const count = (rank: number) => all().filter((r) => r.rank === rank).length;
  const missed = createMemo(() => unchecked(q.data ?? []));
  return (
    <div class="page mx-auto flex h-full max-w-[2000px] flex-col gap-1.5 p-1.5">
      <section class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header class="pane-strip">
          <h2 class="pane-tab"><ShieldCheck size={14} />Stop loss screener<span class={`count ${count(0) + count(1) ? "warn" : ""}`}>{count(0) + count(1)}</span></h2>
          <span class="flex items-center gap-3 text-[12px]">
            <span class={count(0) ? "font-semibold text-down" : "text-muted"}>{count(0)} act now</span>
            <span class={count(1) ? "font-semibold text-warn-ink" : "text-muted"}>{count(1)} unprotected</span>
            <span class="text-muted">{count(2)} protected</span>
          </span>
          <div class="flex-1" />
          <label class="flex items-center gap-1.5 text-[12px] text-muted"><input type="checkbox" checked={only()} onChange={(e) => setOnly(e.currentTarget.checked)} />Problems only</label>
        </header>
        <Show when={q.isError}><p class="border-b border-line px-3 py-1.5 text-[12px] font-semibold text-down">The screener cannot be read, so nothing here is current.</p></Show>
        <Show when={missed().length}>
          <p class="border-b border-line px-3 py-1.5 text-[12px] text-warn-ink">Not checked: <For each={missed().slice(0, 8)}>{(m, i) => <span>{i() ? ", " : ""}{m.label} ({m.why})</span>}</For>{missed().length > 8 ? ` and ${missed().length - 8} more` : ""}</p>
        </Show>
        <DataGrid id="screener" rows={rows()} cols={COLS} density="roomy" rowId={(r) => r.id} empty={missed().length ? "Nothing to show from the accounts that could be checked." : "No open positions in any account."} />
      </section>
    </div>
  );
}
