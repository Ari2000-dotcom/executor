// Contracts kept in sight with their live price.
import { brokerSuffix } from "./api";
import { fromStore } from "./ext";
import type { Instr } from "./api";
import { want } from "./watch";

export const MOST_WATCHED = 20;
const KEY = (import.meta.env.DEV && location.search.includes("demo") ? "ex-watch-demo" : "ex-watch") + brokerSuffix;
const load = (): Instr[] => {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(l) ? l.filter((i) => i && i.token && i.symbol) : [];
  } catch { return []; }
};
let list = load();
const subs = new Set<() => void>();
const tell = () => { want("watchlist", list); subs.forEach((f) => f()); };
want("watchlist", list);
window.addEventListener("storage", (e) => { if (e.key === KEY) { list = load(); tell(); } });

const same = (a: Instr, b: Instr) => a.token === b.token && a.exchange === b.exchange;
export const useWatchlist = () => fromStore((f) => { subs.add(f); return () => subs.delete(f); }, () => list);
export function toggleWatch(i: Instr) {
  list = list.some((x) => same(x, i)) ? list.filter((x) => !same(x, i)) : [...list, i].slice(0, MOST_WATCHED);
  localStorage.setItem(KEY, JSON.stringify(list));
  tell();
}
export const isWatched = (l: Instr[], i: Instr) => l.some((x) => same(x, i));
