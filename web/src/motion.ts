// Which rows are on their way out, so the tables can animate them. Shared by whoever starts the action and the table.
import { useSyncExternalStore } from "react";

/** sending: asked, no answer yet · cancel: accepted, leaving · exit: position being closed */
export type Going = "sending" | "cancel" | "exit";
let marks: ReadonlyMap<string, Going> = new Map();
const listeners = new Set<() => void>();
const publish = (next: Map<string, Going>) => { marks = next; listeners.forEach((f) => f()); };

export const mark = (id: string, kind: Going) => publish(new Map(marks).set(id, kind));
export const unmark = (...ids: string[]) => {
  const next = new Map(marks);
  ids.forEach((id) => next.delete(id));
  publish(next);
};
export const isMarked = (id: string) => marks.has(id);
export const useGoing = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => marks);

/** how long a cancelled row takes to leave, matching `.leaving` in styles/table.css */
export const LEAVE_MS = 520;
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const calm = () => document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
