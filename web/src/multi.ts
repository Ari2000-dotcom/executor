// The all-accounts view of Positions and Orders: which accounts are shown, and each one's book.
// Every account answers on its own address (/a/<id>/api/...), so no account's data mixes with another's.
import { createMemo } from "solid-js";
import { createQueries } from "./query";
import { fromStore } from "./ext";
import { asError, call, type AccountRow, type Acct, type Book, type Funds, type Order, type Position } from "./api";

type Pref = { all: boolean; ids: string[] | null };
const KEY = "ex-multi";
/** more than this are not ticked by themselves: each one is asked for its book again and again */
export const AUTO_LIMIT = 20;

const stored = (): Pref => { try { return { all: false, ids: null, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return { all: false, ids: null }; } };
let pref = stored();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const setMulti = (p: Partial<Pref>) => { pref = { ...pref, ...p }; localStorage.setItem(KEY, JSON.stringify(pref)); subs.forEach((f) => f()); };
export const useMulti = () => fromStore(subscribe, () => pref);

export type AccountState = { loading: boolean; error: string; positions: Position[]; open: number; waiting: number; cancellable: number; appOnly: number; alerts: number };

/** The books of the ticked accounts. Nothing is asked for while the view is not on screen. */
export function useAllBooks(accounts: () => AccountRow[], shown: () => boolean) {
  const multi = useMulti();
  const chosen = createMemo<AccountRow[]>((before) => {
    const ids = multi().ids;
    const ready = accounts().filter((a) => a.loggedIn);
    const next = ids ? ready.filter((a) => ids.includes(a.id)) : ready.slice(0, AUTO_LIMIT);
    return next.length === before.length && next.every((a, i) => a === before[i]) ? before : next;
  }, []);
  const ids = createMemo(() => chosen().map((a) => a.id).join());
  // the more accounts, the longer between two reads of the same one
  const every = createMemo(() => Math.max(3000, chosen().length * 300));
  const list = createMemo(() => (ids() ? ids().split(",") : []));
  const books = createQueries<Book>(() => list().map((id) => ({ queryKey: ["abook", id], queryFn: () => call<Book>("/api/book", undefined, id), subscribed: shown(), enabled: shown(), refetchInterval: every(), retry: false })));
  const funds = createQueries<Funds>(() => list().map((id) => ({ queryKey: ["afunds", id], queryFn: () => call<Funds>("/api/funds", undefined, id), subscribed: shown(), enabled: shown(), refetchInterval: every() * 4, retry: false })));

  const all = createMemo(() => {
    const state = new Map<string, AccountState>();
    const positions: Position[] = [];
    const orders: Order[] = [];
    chosen().forEach((a, i) => {
      const q = books()[i], b = q?.data;
      const acct: Acct = { id: a.id, label: a.label, client: a.client, positions: b?.positions ?? [], issues: b?.issues ?? [] };
      for (const p of acct.positions) positions.push({ ...p, _acct: acct });
      for (const o of b?.orders ?? []) orders.push({ ...o, _acct: acct });
      state.set(a.id, {
        loading: !q || q.isLoading, error: q?.error ? asError(q.error).title : "", positions: acct.positions,
        open: acct.positions.filter((p) => p.open).length, waiting: (b?.orders ?? []).filter((o) => o._open).length,
        // an OCO made in the Angel One app can only be cancelled there
        cancellable: (b?.orders ?? []).filter((o) => o._open && !o._app_only).length, appOnly: (b?.orders ?? []).filter((o) => o._open && o._app_only).length, alerts: (b?.danger ?? 0) + (b?.warn ?? 0),
      });
    });
    return { state, positions, orders };
  });
  const money = createMemo(() => {
    const known = funds().filter((f) => f.data);
    return known.length ? { used: known.reduce((s, f) => s + f.data!.used, 0), cash: known.reduce((s, f) => s + f.data!.cash, 0), partial: known.length < chosen().length } : null;
  });
  return {
    get chosen() { return chosen(); }, get state() { return all().state; }, get positions() { return all().positions; }, get orders() { return all().orders; },
    get money() { return money(); }, get every() { return every(); }, get loading() { return books().some((b) => b.isLoading); },
  };
}
