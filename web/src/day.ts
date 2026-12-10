// The day's MTM as it went, and the two lines you do not want to cross unnoticed: a loss limit and a target.
// Recorded by this page for the account on screen, so it starts when Executor is opened. It only warns.
import { useSyncExternalStore } from "react";
import { getAccount } from "./api";
import { dayOf } from "./notify";

export type Day = {
  day: string; points: [number, number][]; high: number; low: number;
  /** rupees; null when not set */
  loss: number | null; target: number | null;
  lossFired: boolean; targetFired: boolean;
};
export type Crossed = "loss" | "target";

const EVERY = 15_000;
const KEEP = 2400; // ten hours at one point in fifteen seconds
const KEY = `ex-day-${getAccount()}${import.meta.env.DEV && location.search.includes("demo") ? "-demo" : ""}`;
const empty = (day: string): Day => ({ day, points: [], high: 0, low: 0, loss: null, target: null, lossFired: false, targetFired: false });

/** a new day keeps the two limits and starts everything else again */
const today = (d: Day, now: number): Day => (d.day === dayOf(now) ? d : { ...empty(dayOf(now)), loss: d.loss, target: d.target });
const load = (): Day => {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || "null");
    if (d && Array.isArray(d.points)) return today(d, Date.now());
  } catch { /* start fresh */ }
  return empty(dayOf(Date.now()));
};

let state = load();
const subs = new Set<() => void>();
const set = (next: Day) => {
  state = next;
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* keep it in memory */ }
  subs.forEach((f) => f());
};

/** the day as it stands, without listening for changes */
export const getDay = () => today(state, Date.now());

export const useDay = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);

/** Changing a limit arms it again. */
export const setLimit = (which: Crossed, value: number | null) => set({ ...state, [which]: value, [`${which}Fired`]: false });

/** Takes the MTM as it is now and says which limits it has just crossed. */
export function record(value: number, now = Date.now()): Crossed[] {
  const d = today(state, now);
  const first = !d.points.length;
  const high = first ? value : Math.max(d.high, value), low = first ? value : Math.min(d.low, value);
  const due = first || now - d.points[d.points.length - 1][0] >= EVERY;
  const crossed: Crossed[] = [];
  if (d.loss && !d.lossFired && value <= -d.loss) crossed.push("loss");
  if (d.target && !d.targetFired && value >= d.target) crossed.push("target");
  if (d === state && !due && !crossed.length && high === d.high && low === d.low) return crossed;
  set({
    ...d, high, low,
    points: due ? [...d.points.slice(1 - KEEP), [now, Math.round(value * 100) / 100]] : d.points,
    lossFired: d.lossFired || crossed.includes("loss"), targetFired: d.targetFired || crossed.includes("target"),
  });
  return crossed;
}
