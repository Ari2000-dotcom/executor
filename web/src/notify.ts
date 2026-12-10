// The notification log: what happened and exactly when. Kept in this browser, so a reload loses nothing.
// Times are when this page heard of the event, shown in India time whatever the computer is set to.

export type Level = "error" | "warn" | "ok" | "info";
export type Category = "order" | "risk" | "system";
/** The order or position a line is about, as Angel One sent it. */
export type Facts = { side?: string; symbol?: string; qty?: string; filled?: string; net?: string; price?: string; avg?: string; trigger?: string; kind?: string; product?: string; orderid?: string; exchangeTime?: string };
export type Draft = { level: Level; cat: Category; title: string; message?: string; hint?: string; broker?: string; account?: string; facts?: Facts };
export type Entry = Draft & {
  id: string;
  /** when it last happened */
  at: number;
  /** when it first happened, if it repeated */
  first?: number;
  /** how many times, if more than once */
  n?: number;
};

import { contractOf } from "./contract";

const demo = import.meta.env.DEV && location.search.includes("demo");
export const LOG_KEY = demo ? "ex-notify-demo" : "ex-notify";
export const READ_KEY = `${LOG_KEY}-read`;
export const KEEP = 1000;

let seq = 0;
export const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export function loadLog(): Entry[] {
  try {
    const list = JSON.parse(localStorage.getItem(LOG_KEY) || "[]");
    return Array.isArray(list) ? list.filter((e) => e && typeof e.at === "number" && typeof e.title === "string") : [];
  } catch { return []; }
}

export function saveLog(list: Entry[]) {
  try { localStorage.setItem(LOG_KEY, JSON.stringify(list)); } catch { /* storage full or blocked: the log stays in memory */ }
}

/** Newest first. The same problem coming back within a minute is counted on its line instead of filling the log. */
export function addEntry(list: Entry[], d: Draft, merge = false, at = Date.now()): Entry[] {
  const i = merge ? list.findIndex((e) => at - e.at < 60_000 && e.level === d.level && e.title === d.title && e.message === d.message && e.account === d.account) : -1;
  if (i >= 0) {
    const old = list[i];
    return [{ ...old, at, first: old.first ?? old.at, n: (old.n ?? 1) + 1 }, ...list.slice(0, i), ...list.slice(i + 1)];
  }
  return [{ ...d, id: newId(), at }, ...list].slice(0, KEEP);
}

const IST = "Asia/Kolkata";
const dayF = new Intl.DateTimeFormat("en-GB", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" });
const weekF = new Intl.DateTimeFormat("en-GB", { timeZone: IST, weekday: "short" });
const clockF = new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export const dayOf = (at: number) => dayF.format(at);
export const clockOf = (at: number) => clockF.format(at);
/** 11 Dec 2026 · 14:05:09.214 IST */
export const stamp = (at: number) => `${dayOf(at)} · ${clockOf(at)}.${String(at % 1000).padStart(3, "0")} IST`;

export function dayName(at: number, now = Date.now()) {
  const day = dayOf(at);
  const word = day === dayOf(now) ? "Today" : day === dayOf(now - 86_400_000) ? "Yesterday" : weekF.format(at);
  return `${word} · ${day}`;
}

export function ago(at: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 5 ? "just now" : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86_400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86_400)}d ago`;
}

/** Angel One's order update as facts. A zero price means there is none, so it is left out. */
export function orderFacts(o: Record<string, unknown> | undefined): Facts | undefined {
  if (!o) return undefined;
  const word = (k: string) => String(o[k] ?? "").trim() || undefined;
  const money = (k: string) => (Number(o[k]) > 0 ? Number(o[k]).toFixed(2) : undefined);
  return {
    side: word("transactiontype"), symbol: word("tradingsymbol"), qty: word("quantity"), filled: word("filledshares"),
    price: money("price"), avg: money("averageprice"), trigger: money("triggerprice"),
    kind: word("ordertype")?.replace(/_/g, " "), product: word("producttype"), orderid: word("orderid"), exchangeTime: word("exchtime") ?? word("updatetime"),
  };
}

const FACT_NAMES: [keyof Facts, string][] = [
  ["qty", "Qty"], ["filled", "Filled"], ["net", "Net qty"], ["price", "Price"], ["avg", "Avg. price"], ["trigger", "Trigger"],
  ["symbol", "Contract"], ["kind", "Order type"], ["product", "Product"], ["orderid", "Order no."], ["exchangeTime", "Exchange time"],
];
/** The facts there are, as name and value, in reading order. Side is drawn on its own. */
export const factList = (f: Facts): [string, string][] => FACT_NAMES.flatMap(([k, name]) => (f[k] ? [[name, f[k]!] as [string, string]] : []));

export const LEVEL_WORD: Record<Level, string> = { error: "Error", warn: "Warning", ok: "Done", info: "Info" };
export const CAT_WORD: Record<Category, string> = { order: "Order", risk: "Risk", system: "System" };

// a spreadsheet must never run a cell as a formula
const cell = (v: unknown) => {
  const s = String(v ?? "");
  return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
};

export function toCsv(list: Entry[]) {
  const head = ["Time (IST)", "First seen (IST)", "Times", "Level", "Type", "Account", "Title", "Message", "What to do", "Angel One said", "Underlying", "Strike price", "Option", "Expiry date", "Side", ...FACT_NAMES.map(([, name]) => name)];
  const parts = (e: Entry) => { const c = e.facts?.symbol ? contractOf(e.facts.symbol) : null; return [c?.under, c?.strike, c?.kind, c?.expiry]; };
  const rows = list.map((e) => [stamp(e.at), e.first ? stamp(e.first) : "", e.n ?? 1, LEVEL_WORD[e.level], CAT_WORD[e.cat], e.account, e.title, e.message, e.hint, e.broker,
    ...parts(e), e.facts?.side, ...FACT_NAMES.map(([k]) => e.facts?.[k])]);
  return "﻿" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}

// ---------------------------------------------------------------- risk findings

export type Finding = { key: string } & Draft;

/**
 * What to write down when the list of findings changes: each one as it appears and again as it clears.
 * What is already on is remembered for the day, so a reload does not write it twice.
 * `complete` is false when something could not be read: then a missing finding is not called cleared.
 */
export function riskChanges(scope: string, findings: Finding[], complete = true): Draft[] {
  const store = `${LOG_KEY}-on-${scope}`;
  const today = dayOf(Date.now());
  let on: Record<string, Draft> = {};
  try {
    const saved = JSON.parse(localStorage.getItem(store) || "null");
    if (saved?.day === today) on = saved.on;
  } catch { /* start fresh */ }

  const out: Draft[] = [];
  const next: Record<string, Draft> = complete ? {} : { ...on };
  for (const { key, ...d } of findings) {
    if (!on[key]) out.push(d);
    next[key] = d;
  }
  if (complete) {
    for (const [key, d] of Object.entries(on)) {
      if (!next[key]) out.push({ level: "ok", cat: "risk", title: `Cleared: ${d.title}`, account: d.account });
    }
  }
  try { localStorage.setItem(store, JSON.stringify({ day: today, on: next })); } catch { /* ignore */ }
  return out;
}
