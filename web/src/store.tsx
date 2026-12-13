// Shared state: login session, live order feed and the notification log.
import { createContext, createEffect, createMemo, createSignal, onCleanup, useContext, type JSX } from "solid-js";
import { createQuery, queryClient as qc } from "./query";
import { addr, api, asError, learnBroker, type ApiError, type Book, type Order, type Session } from "./api";
import { pushTicks } from "./ticks";
import { popUp } from "./components/Toasts";
import { play } from "./sound";
import { listen } from "./alerts";
import { watching } from "./watch";
import { LOG_KEY, READ_KEY, addEntry, loadLog, orderFacts, saveLog, type Draft, type Entry, type Level } from "./notify";

type Ctx = {
  session: Session | undefined;
  loggedIn: boolean;
  live: boolean;
  feedLive: boolean;
  entries: Entry[];
  /** a line in the log, without a pop-up */
  log: (level: Level, msg: string) => void;
  /** a line in the log, with a pop-up if asked */
  notify: (d: Draft, pop?: boolean, merge?: boolean) => void;
  clearLog: () => void;
  /** no pop-ups while the log itself is open */
  setQuiet: (on: boolean) => void;
  fail: (e: unknown) => void;
  good: (title: string, message: string) => void;
  refresh: () => void;
};

const C = createContext<Ctx>(null as unknown as Ctx);
/** Read its fields where they are used (app.loggedIn), never by taking them apart, or they stop updating. */
export const useApp = () => useContext(C);

export function AppProvider(props: { children: JSX.Element }) {
  const [entries, setEntries] = createSignal<Entry[]>(loadLog());
  let quiet = false;
  let account: string | undefined;
  const [live, setLive] = createSignal(false);
  const [feedLive, setFeedLive] = createSignal(false);
  let soon: number | undefined;
  let lastQuiet = { key: "", at: 0 };

  const session = createQuery(() => ({ queryKey: ["session"], queryFn: api.session, refetchInterval: 5000 }));
  const loggedIn = createMemo(() => !!session.data?.loggedIn);
  createEffect(() => { account = (session.data as { account?: { label?: string } } | undefined)?.account?.label || session.data?.client || account; });
  createEffect(() => saveLog(entries()));
  createEffect(() => learnBroker(session.data?.broker));
  // cleared in another browser tab: clear here too, or this tab would write the old lines back
  const other = (e: StorageEvent) => { if (e.key === LOG_KEY && e.newValue === null) setEntries([]); };
  window.addEventListener("storage", other);
  onCleanup(() => window.removeEventListener("storage", other));

  const notify = (d: Draft, pop = false, merge = false) => {
    const draft = { ...d, account: d.account ?? account };
    const at = Date.now();
    setEntries((l) => addEntry(l, draft, merge, at));
    if (pop && !quiet) popUp({ ...draft, id: "", at });
    // heard for what pops up, and for a fill, which is quiet on screen
    if (pop || (draft.cat === "order" && draft.level === "ok")) play(draft.level);
  };
  const log = (level: Level, msg: string) => notify({ level, cat: "system", title: msg });
  const clearLog = () => { setEntries([]); localStorage.removeItem(LOG_KEY); localStorage.removeItem(READ_KEY); };
  const setQuiet = (on: boolean) => { quiet = on; };
  const fail = (e: unknown) => {
    const x = asError(e);
    // The same background problem does not pop up again for a minute; the log still counts it.
    const key = x.code + x.title;
    const again = key === lastQuiet.key && Date.now() - lastQuiet.at < 60000;
    if (!again) lastQuiet = { key, at: Date.now() };
    notify({ level: "error", cat: "system", title: x.title, message: x.message, hint: x.hint, broker: x.broker }, !again, true);
  };
  const good = (title: string, message: string) => notify({ level: "ok", cat: /account|logged/i.test(title) ? "system" : "order", title, message }, true);
  const refresh = () => {
    for (const k of ["session", "book", "funds", "trades", "holdings", "gtt", "abook", "afunds"]) qc.invalidateQueries({ queryKey: [k] });
  };

  // An order update from the exchange changes the row on screen at once; the full book follows a moment later.
  const patchOrder = (o: Record<string, string>) => {
    qc.setQueryData<Book>(["book"], (b) => {
      if (!b) return b;
      const id = String(o.orderid || "");
      const i = id ? b.orders.findIndex((x) => String(x.orderid) === id) : -1; // OCO rows have no order number
      if (i < 0) return b;
      const status = (o.orderstatus || o.status || b.orders[i]._status || "").toLowerCase();
      const open = ["open", "trigger pending", "open pending", "modify pending", "modify validation pending", "modified", "cancel pending", "validation pending", "put order req received", "after market order req received", "modify after market order req received"].includes(status);
      const next: Order = { ...b.orders[i], filledshares: o.filledshares ?? b.orders[i].filledshares, averageprice: o.averageprice ?? b.orders[i].averageprice,
        price: o.price ?? b.orders[i].price, triggerprice: o.triggerprice ?? b.orders[i].triggerprice, quantity: o.quantity ?? b.orders[i].quantity,
        updatetime: o.updatetime || b.orders[i].updatetime, _status: status, _open: open, _note: ["rejected", "cancelled"].includes(status) && o.text ? o.text : b.orders[i]._note };
      const orders = b.orders.slice(); orders[i] = next;
      return { ...b, orders };
    });
    clearTimeout(soon);
    soon = window.setTimeout(() => { qc.invalidateQueries({ queryKey: ["book"] }); qc.invalidateQueries({ queryKey: ["funds"] }); }, 700);
  };

  // dev server with ?demo only: sample lines, so the log has something to show
  if (import.meta.env.DEV && location.search.includes("demo") && !loadLog().length) {
    let alive = true;
    void import("./demo").then((d) => {
      if (!alive) return;
      const [latest, ...older] = d.demoNotices();
      setEntries((l) => (l.length ? l : older.reduceRight((all, n) => addEntry(all, n, false, Date.now() - n.ago * 1000), [] as Entry[])));
      window.setTimeout(() => notify(latest, true), 800);
    });
    onCleanup(() => { alive = false; });
  }

  // price alerts ring through the same log and pop-ups as everything else
  createEffect(() => { const stop = watching(loggedIn()); if (typeof stop === "function") onCleanup(stop); });
  const unlisten = listen((a, last) => notify({
    level: "warn", cat: "risk", title: "Price alert reached",
    message: `The price ${a.dir === "above" ? "rose to" : "fell to"} ${last.toFixed(2)}. Your alert was ${a.price.toFixed(2)}.`,
    facts: { symbol: a.symbol },
  }, true));
  if (typeof unlisten === "function") onCleanup(unlisten);

  // a rejected login token anywhere means the session query should re-check
  const lost = () => qc.invalidateQueries({ queryKey: ["session"] });
  window.addEventListener("session-lost", lost);
  onCleanup(() => window.removeEventListener("session-lost", lost));

  // live feed from the server (order updates from Angel One arrive here)
  {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;
    const connect = () => {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + addr("/live"));
      ws.onmessage = (m) => {
        let v: any;
        try { v = JSON.parse(m.data); } catch { return; }
        if (v.type === "log") log(v.level, v.text);
        else if (v.type === "ws") setLive(!!v.connected);
        else if (v.type === "feedws") setFeedLive(!!v.connected);
        else if (v.type === "ticks") pushTicks(v.t);
        else if (v.type === "notice") { notify({ level: v.good ? "ok" : "warn", cat: "system", title: v.title, message: v.message, hint: v.hint }, true); refresh(); }
        else if (v.type === "session") { qc.invalidateQueries({ queryKey: ["session"] }); refresh(); }
        // the server has just read the funds again after an order update: it has them ready
        else if (v.type === "funds") qc.invalidateQueries({ queryKey: ["funds"] });
        else if (v.type === "order") {
          const facts = orderFacts(v.order);
          if (v.code === "AB03" && v.reason)
            notify({ facts, level: "error", cat: "order", title: "Order rejected: " + v.reason.title, message: `${v.summary}\n${v.reason.message}`, hint: v.reason.hint, broker: v.reason.broker }, true);
          else notify({ level: v.code === "AB05" ? "ok" : v.code === "AB03" ? "error" : v.code === "AB02" || v.code === "AB07" ? "warn" : "info", cat: "order", title: v.summary, facts });
          if (v.order) patchOrder(v.order); else refresh();
        }
      };
      ws.onclose = () => { setLive(false); if (!closed) timer = window.setTimeout(connect, 2000); };
    };
    connect();
    onCleanup(() => { closed = true; clearTimeout(timer); ws?.close(); });
  }

  const value: Ctx = {
    get session() { return session.data; },
    get loggedIn() { return loggedIn(); },
    get live() { return live() || !!session.data?.wsConnected; },
    get feedLive() { return feedLive() || !!session.data?.feedConnected; },
    get entries() { return entries(); },
    log, notify, clearLog, setQuiet, fail, good, refresh,
  };
  return <C.Provider value={value}>{props.children}</C.Provider>;
}

export type { ApiError };
