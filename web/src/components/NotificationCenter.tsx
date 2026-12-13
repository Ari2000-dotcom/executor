// The bell and the notification log behind it: everything that happened, newest first, each line stamped.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import Bell from "lucide-solid/icons/bell";
import Download from "lucide-solid/icons/download";
import Search from "lucide-solid/icons/search";
import Trash2 from "lucide-solid/icons/trash-2";
import Volume2 from "lucide-solid/icons/volume-2";
import VolumeX from "lucide-solid/icons/volume-x";
import X from "lucide-solid/icons/x";
import LevelIcon from "./LevelIcon";
import { FactStrip, Marked } from "./NoteDetail";
import { OPEN_LOG, clearPopUps } from "./Toasts";
import { useApp } from "../store";
import { contractOf, contractWords } from "../contract";
import { CAT_WORD, KEEP, LEVEL_WORD, READ_KEY, ago, clockOf, dayName, dayOf, stamp, toCsv, type Entry, type Level } from "../notify";
import { useEscape, useOnlySidePanel } from "../overlay";
import { setSound, soundOn } from "../sound";

const TABS: { id: Level | "all"; label: string }[] = [
  { id: "all", label: "All" }, { id: "error", label: "Errors" }, { id: "warn", label: "Warnings" }, { id: "ok", label: "Done" }, { id: "info", label: "Info" },
];

/** so that "nifty 25800" finds a line that only has the code */
const readable = (e: Entry) => `${e.title} ${e.message ?? ""} ${e.facts?.symbol ?? ""}`.split(/[\s:,]+/)
  .map((w) => { const c = contractOf(w); return c ? contractWords(c) : ""; }).join(" ");

export default function NotificationCenter() {
  const app = useApp();
  const [open, setOpen] = createSignal(false);
  const [readAt, setReadAt] = createSignal(Number(localStorage.getItem(READ_KEY)) || 0);
  // what was unread when the panel was opened keeps its mark while it is being read
  const [markFrom, setMarkFrom] = createSignal(readAt());
  let bell!: HTMLButtonElement;

  const unread = createMemo(() => app.entries.filter((e) => e.at > readAt()));
  const urgent = () => unread().some((e) => e.level === "error");

  const show = () => { setMarkFrom(Number(localStorage.getItem(READ_KEY)) || 0); setOpen(true); };
  const close = () => { setOpen(false); bell.focus(); };

  useOnlySidePanel("log", open, () => setOpen(false));
  window.addEventListener(OPEN_LOG, show);
  onCleanup(() => window.removeEventListener(OPEN_LOG, show));

  // while the log is on screen nothing pops over it, and what arrives counts as read
  createEffect(on(open, (is) => {
    app.setQuiet(is);
    if (is) clearPopUps();
  }));
  createEffect(() => {
    app.entries;
    if (!open()) return;
    const now = Date.now();
    localStorage.setItem(READ_KEY, String(now));
    setReadAt(now);
  });

  return (
    <>
      <button ref={bell} type="button" class="icon-btn relative" onClick={() => (open() ? close() : show())} aria-label="Notifications" aria-expanded={open()}
        title={unread().length ? `Notifications: ${unread().length} unread` : "Notifications"}>
        <Bell size={15} />
        <Show when={unread().length}><span class={`note-badge num ${urgent() ? "urgent" : ""}`}>{unread().length > 99 ? "99+" : unread().length}</span></Show>
      </button>
      <Show when={open()}><Portal><Panel entries={app.entries} markFrom={markFrom()} onClose={close} onClear={app.clearLog} /></Portal></Show>
    </>
  );
}

function Panel(props: { entries: Entry[]; markFrom: number; onClose: () => void; onClear: () => void }) {
  const [tab, setTab] = createSignal<Level | "all">("all");
  const [find, setFind] = createSignal("");
  const [sure, setSure] = createSignal(false);
  const [sound, setSoundState] = createSignal(soundOn());
  const [now, setNow] = createSignal(Date.now());

  const tick = window.setInterval(() => setNow(Date.now()), 5000);
  onCleanup(() => clearInterval(tick));
  useEscape(() => props.onClose());
  createEffect(() => {
    if (!sure()) return;
    const t = window.setTimeout(() => setSure(false), 4000);
    onCleanup(() => clearTimeout(t));
  });

  const shown = createMemo(() => {
    const q = find().trim().toLowerCase();
    return props.entries.filter((e) => (tab() === "all" || e.level === tab())
      && (!q || [e.title, e.message, e.hint, e.broker, e.account, CAT_WORD[e.cat], stamp(e.at), ...Object.values(e.facts ?? {}), readable(e)].join(" ").toLowerCase().includes(q)));
  });

  // one block per day, in India time
  const days = createMemo(() => {
    const out: { day: string; rows: Entry[] }[] = [];
    for (const e of shown()) {
      const day = dayOf(e.at);
      if (out[out.length - 1]?.day !== day) out.push({ day, rows: [] });
      out[out.length - 1].rows.push(e);
    }
    return out;
  });

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(shown())], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `executor-log-${dayOf(Date.now()).replace(/ /g, "-")}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };
  const count = (id: Level | "all") => (id === "all" ? props.entries.length : props.entries.filter((e) => e.level === id).length);

  return (
    <>
      <div class="fixed inset-0 z-40 bg-scrim" onMouseDown={() => props.onClose()} />
      <aside ref={(el) => queueMicrotask(() => el.focus())} tabindex={-1} role="dialog" aria-label="Notifications" class="note-panel fixed bottom-0 right-0 top-0 z-50 flex w-[460px] max-w-[96vw] flex-col border-l border-line-strong bg-panel text-[13px] text-text shadow-pop outline-none">
        <header class="flex items-center gap-1.5 border-b border-line bg-raised py-2 pl-3.5 pr-2">
          <span class="text-[14px] font-semibold text-bright">Notifications</span>
          <span class="num text-xs text-muted">{props.entries.length}</span>
          <span class="flex-1" />
          <button type="button" class="icon-btn" aria-pressed={sound()} aria-label="Sounds" title={sound() ? "Sounds are on: fills, rejections and alerts. Click to silence" : "Sounds are off. Click to hear fills, rejections and alerts"}
            onClick={() => { const next = !sound(); setSound(next); setSoundState(next); }}>
            {sound() ? <Volume2 size={15} class="text-buy" /> : <VolumeX size={15} />}
          </button>
          <button type="button" class="btn btn-sm" onClick={download} disabled={!shown().length} title="Save the lines shown as a CSV file"><Download size={13} />CSV</button>
          <button type="button" class={`btn btn-sm ${sure() ? "!text-down" : ""}`} disabled={!props.entries.length} onClick={() => { if (!sure()) return setSure(true); props.onClear(); setSure(false); }} title="Delete the whole log">
            <Trash2 size={13} />{sure() ? "Delete all?" : "Clear"}
          </button>
          <button type="button" class="icon-btn" onClick={() => props.onClose()} aria-label="Close"><X size={15} /></button>
        </header>

        <div class="space-y-2 border-b border-line px-3 py-2">
          <div class="flex gap-1" role="tablist" aria-label="Level">
            <For each={TABS}>{(t) => <button type="button" role="tab" aria-selected={tab() === t.id} class={`note-tab ${tab() === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>{t.label}<span class="num">{count(t.id)}</span></button>}</For>
          </div>
          <label class="relative block">
            <Search size={13} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input class="field w-full !pl-8" value={find()} onInput={(e) => setFind(e.currentTarget.value)} placeholder="Search symbol, account, message or time" aria-label="Search the log" />
          </label>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <Show when={!shown().length}>
            <div class="px-6 py-14 text-center text-muted">
              <Bell size={22} class="mx-auto mb-2 opacity-60" />
              {props.entries.length ? "Nothing matches." : "Nothing yet."}
            </div>
          </Show>
          <For each={days().map((d) => d.day)}>
            {(day) => {
              const rows = () => days().find((d) => d.day === day)?.rows ?? [];
              return (
                <section>
                  <h3 class="note-day">{rows()[0] ? dayName(rows()[0].at, now()) : day}</h3>
                  <ol>
                    <For each={rows()}>
                      {(e) => (
                        <li class={`note-row lv-${e.level} ${e.at > props.markFrom ? "unread" : ""}`}>
                          <span class="note-icon"><LevelIcon level={e.level} /></span>
                          <div class="min-w-0 flex-1">
                            <div class="flex items-baseline gap-2">
                              <span class="min-w-0 flex-1 break-words font-semibold leading-snug text-bright"><Marked text={e.title} /></span>
                              {e.n && <span class="note-times num" title={`First at ${stamp(e.first!)}`}>×{e.n}</span>}
                              <span class="shrink-0 text-[11px] text-muted">{ago(e.at, now())}</span>
                            </div>
                            {e.message && <div class="mt-0.5 whitespace-pre-line break-words text-xs leading-relaxed"><Marked text={e.message} /></div>}
                            {e.facts && <FactStrip facts={e.facts} />}
                            {e.hint && <div class="mt-1 break-words text-xs text-ink2">{e.hint}</div>}
                            {e.broker && <div class="mt-1 break-words text-[11px] text-muted">The broker said: {e.broker}</div>}
                            <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                              <time class="num" dateTime={new Date(e.at).toISOString()}>{stamp(e.at)}</time>
                              <span class="note-tag">{CAT_WORD[e.cat]}</span>
                              <span class="sr-only">{LEVEL_WORD[e.level]}</span>
                              {e.account && <span class="truncate">{e.account}</span>}
                              {e.first && <span class="num">first {clockOf(e.first)}</span>}
                            </div>
                          </div>
                        </li>
                      )}
                    </For>
                  </ol>
                </section>
              );
            }}
          </For>
        </div>

        <footer class="border-t border-line px-3.5 py-1.5 text-[11px] text-muted" title="Only what happened while this page was open is here">
          Saved in this browser · newest {KEEP.toLocaleString("en-IN")} · India time
        </footer>
      </aside>
    </>
  );
}
