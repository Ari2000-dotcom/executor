// The bell and the notification log behind it: everything that happened, newest first, each line stamped.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, Download, Search, Trash2, X } from "lucide-react";
import LevelIcon from "./LevelIcon";
import { FactStrip, Marked } from "./NoteDetail";
import { OPEN_LOG, clearPopUps } from "./Toasts";
import { useApp } from "../store";
import { contractOf, contractWords } from "../contract";
import { CAT_WORD, KEEP, LEVEL_WORD, READ_KEY, ago, clockOf, dayName, dayOf, stamp, toCsv, type Entry, type Level } from "../notify";
import { useEscape, useOnlySidePanel } from "../overlay";
import { setSound, soundOn } from "../sound";
import { Volume2, VolumeX } from "lucide-react";

const TABS: { id: Level | "all"; label: string }[] = [
  { id: "all", label: "All" }, { id: "error", label: "Errors" }, { id: "warn", label: "Warnings" }, { id: "ok", label: "Done" }, { id: "info", label: "Info" },
];

/** so that "nifty 25800" finds a line that only has the code */
const readable = (e: Entry) => `${e.title} ${e.message ?? ""} ${e.facts?.symbol ?? ""}`.split(/[\s:,]+/)
  .map((w) => { const c = contractOf(w); return c ? contractWords(c) : ""; }).join(" ");

export default function NotificationCenter() {
  const { entries, clearLog, setQuiet } = useApp();
  const [open, setOpen] = useState(false);
  const [readAt, setReadAt] = useState(() => Number(localStorage.getItem(READ_KEY)) || 0);
  // what was unread when the panel was opened keeps its mark while it is being read
  const [markFrom, setMarkFrom] = useState(readAt);
  const bell = useRef<HTMLButtonElement>(null);

  const unread = entries.filter((e) => e.at > readAt);
  const urgent = unread.some((e) => e.level === "error");

  const show = useCallback(() => { setMarkFrom(Number(localStorage.getItem(READ_KEY)) || 0); setOpen(true); }, []);
  const close = useCallback(() => { setOpen(false); bell.current?.focus(); }, []);

  useOnlySidePanel("log", open, () => setOpen(false));
  useEffect(() => {
    window.addEventListener(OPEN_LOG, show);
    return () => window.removeEventListener(OPEN_LOG, show);
  }, [show]);

  // while the log is on screen nothing pops over it, and what arrives counts as read
  useEffect(() => {
    setQuiet(open);
    if (open) clearPopUps();
  }, [open, setQuiet]);
  useEffect(() => {
    if (!open) return;
    const now = Date.now();
    localStorage.setItem(READ_KEY, String(now));
    setReadAt(now);
  }, [open, entries]);

  return (
    <>
      <button ref={bell} type="button" className="icon-btn relative" onClick={() => (open ? close() : show())} aria-label="Notifications" aria-expanded={open}
        title={unread.length ? `Notifications: ${unread.length} unread` : "Notifications"}>
        <Bell size={15} aria-hidden />
        {unread.length > 0 && <span className={`note-badge num ${urgent ? "urgent" : ""}`}>{unread.length > 99 ? "99+" : unread.length}</span>}
      </button>
      {open && createPortal(<Panel entries={entries} markFrom={markFrom} onClose={close} onClear={clearLog} />, document.body)}
    </>
  );
}

function Panel({ entries, markFrom, onClose, onClear }: { entries: Entry[]; markFrom: number; onClose: () => void; onClear: () => void }) {
  const [tab, setTab] = useState<Level | "all">("all");
  const [find, setFind] = useState("");
  const [sure, setSure] = useState(false);
  const [sound, setSoundState] = useState(soundOn);
  const [now, setNow] = useState(Date.now());
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    box.current?.focus();
    const tick = window.setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(tick);
  }, []);
  useEscape(onClose);
  useEffect(() => {
    if (!sure) return;
    const t = window.setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(t);
  }, [sure]);

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return entries.filter((e) => (tab === "all" || e.level === tab)
      && (!q || [e.title, e.message, e.hint, e.broker, e.account, CAT_WORD[e.cat], stamp(e.at), ...Object.values(e.facts ?? {}), readable(e)].join(" ").toLowerCase().includes(q)));
  }, [entries, tab, find]);

  // one block per day, in India time
  const days = useMemo(() => {
    const out: { day: string; rows: Entry[] }[] = [];
    for (const e of shown) {
      const day = dayOf(e.at);
      if (out[out.length - 1]?.day !== day) out.push({ day, rows: [] });
      out[out.length - 1].rows.push(e);
    }
    return out;
  }, [shown]);

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(shown)], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `executor-log-${dayOf(Date.now()).replace(/ /g, "-")}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="fixed inset-0 z-40 bg-scrim" onMouseDown={onClose} />
      <aside ref={box} tabIndex={-1} role="dialog" aria-label="Notifications" className="note-panel fixed bottom-0 right-0 top-0 z-50 flex w-[460px] max-w-[96vw] flex-col border-l border-line-strong bg-panel text-[13px] text-text shadow-pop outline-none">
        <header className="flex items-center gap-1.5 border-b border-line bg-raised py-2 pl-3.5 pr-2">
          <span className="text-[14px] font-semibold text-bright">Notifications</span>
          <span className="num text-xs text-muted">{entries.length}</span>
          <span className="flex-1" />
          <button type="button" className="icon-btn" aria-pressed={sound} aria-label="Sounds" title={sound ? "Sounds are on: fills, rejections and alerts. Click to silence" : "Sounds are off. Click to hear fills, rejections and alerts"}
            onClick={() => { setSound(!sound); setSoundState(!sound); }}>
            {sound ? <Volume2 size={15} aria-hidden className="text-buy" /> : <VolumeX size={15} aria-hidden />}
          </button>
          <button type="button" className="btn btn-sm" onClick={download} disabled={!shown.length} title="Save the lines shown as a CSV file"><Download size={13} aria-hidden />CSV</button>
          <button type="button" className={`btn btn-sm ${sure ? "!text-down" : ""}`} disabled={!entries.length} onClick={() => { if (!sure) return setSure(true); onClear(); setSure(false); }} title="Delete the whole log">
            <Trash2 size={13} aria-hidden />{sure ? "Delete all?" : "Clear"}
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={15} aria-hidden /></button>
        </header>

        <div className="space-y-2 border-b border-line px-3 py-2">
          <div className="flex gap-1" role="tablist" aria-label="Level">
            {TABS.map((t) => {
              const count = t.id === "all" ? entries.length : entries.filter((e) => e.level === t.id).length;
              return (
                <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`note-tab ${tab === t.id ? "on" : ""}`} onClick={() => setTab(t.id)}>
                  {t.label}<span className="num">{count}</span>
                </button>
              );
            })}
          </div>
          <label className="relative block">
            <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input className="field w-full !pl-8" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search symbol, account, message or time" aria-label="Search the log" />
          </label>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {!shown.length && (
            <div className="px-6 py-14 text-center text-muted">
              <Bell size={22} aria-hidden className="mx-auto mb-2 opacity-60" />
              {entries.length ? "Nothing matches." : "Nothing yet."}
            </div>
          )}
          {days.map((d) => (
            <section key={d.day}>
              <h3 className="note-day">{dayName(d.rows[0].at, now)}</h3>
              <ol>
                {d.rows.map((e) => (
                  <li key={e.id} className={`note-row lv-${e.level} ${e.at > markFrom ? "unread" : ""}`}>
                    <span className="note-icon"><LevelIcon level={e.level} /></span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 break-words font-semibold leading-snug text-bright"><Marked text={e.title} /></span>
                        {e.n && <span className="note-times num" title={`First at ${stamp(e.first!)}`}>×{e.n}</span>}
                        <span className="shrink-0 text-[11px] text-muted">{ago(e.at, now)}</span>
                      </div>
                      {e.message && <div className="mt-0.5 whitespace-pre-line break-words text-xs leading-relaxed"><Marked text={e.message} /></div>}
                      {e.facts && <FactStrip facts={e.facts} />}
                      {e.hint && <div className="mt-1 break-words text-xs text-ink2">{e.hint}</div>}
                      {e.broker && <div className="mt-1 break-words text-[11px] text-muted">Angel One said: {e.broker}</div>}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                        <time className="num" dateTime={new Date(e.at).toISOString()}>{stamp(e.at)}</time>
                        <span className="note-tag">{CAT_WORD[e.cat]}</span>
                        <span className="sr-only">{LEVEL_WORD[e.level]}</span>
                        {e.account && <span className="truncate">{e.account}</span>}
                        {e.first && <span className="num">first {clockOf(e.first)}</span>}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>

        <footer className="border-t border-line px-3.5 py-1.5 text-[11px] text-muted" title="Only what happened while this page was open is here">
          Saved in this browser · newest {KEEP.toLocaleString("en-IN")} · India time
        </footer>
      </aside>
    </>
  );
}
