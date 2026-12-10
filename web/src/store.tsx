// Shared state: login session, live order feed, activity log and the messages shown on screen.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addr, api, asError, type ApiError, type Book, type Order, type Session } from "./api";
import { pushTicks } from "./ticks";

export type LogLine = { id: number; t: string; level: "info" | "ok" | "error" | "warn"; msg: string };
export type Toast = { id: number; good: boolean; title: string; message: string; hint?: string; broker?: string };

type Ctx = {
  session: Session | undefined;
  loggedIn: boolean;
  live: boolean;
  feedLive: boolean;
  logs: LogLine[];
  toasts: Toast[];
  log: (level: LogLine["level"], msg: string) => void;
  fail: (e: unknown) => void;
  good: (title: string, message: string) => void;
  dismiss: (id: number) => void;
  refresh: () => void;
};

const C = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(C);

let seq = 1;
const now = () => new Date().toLocaleTimeString("en-GB");

export function AppProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [live, setLive] = useState(false);
  const [feedLive, setFeedLive] = useState(false);
  const soon = useRef<number | undefined>(undefined);
  const lastQuiet = useRef({ key: "", at: 0 });

  const session = useQuery({ queryKey: ["session"], queryFn: api.session, refetchInterval: 5000 });
  const loggedIn = !!session.data?.loggedIn;

  const log = useCallback((level: LogLine["level"], msg: string) => {
    setLogs((l) => [{ id: seq++, t: now(), level, msg }, ...l].slice(0, 300));
  }, []);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((x: Omit<Toast, "id">) => {
    const id = seq++;
    setToasts((t) => [...t.slice(-3), { ...x, id }]);
    if (x.good) setTimeout(() => dismiss(id), 6500);
  }, [dismiss]);
  const fail = useCallback((e: unknown) => {
    const x = asError(e);
    // The same background problem is not shown again for a minute.
    const key = x.code + x.title;
    if (key === lastQuiet.current.key && Date.now() - lastQuiet.current.at < 60000) return;
    lastQuiet.current = { key, at: Date.now() };
    log("error", `${x.title}. ${x.message}${x.broker ? "  Angel One said: " + x.broker : ""}`);
    push({ good: false, title: x.title, message: x.message, hint: x.hint, broker: x.broker });
  }, [log, push]);
  const good = useCallback((title: string, message: string) => push({ good: true, title, message }), [push]);
  const refresh = useCallback(() => {
    for (const k of ["session", "book", "funds", "trades", "holdings", "gtt", "abook", "afunds"]) qc.invalidateQueries({ queryKey: [k] });
  }, [qc]);

  // An order update from the exchange changes the row on screen at once; the full book follows a moment later.
  const patchOrder = useCallback((o: Record<string, string>) => {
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
    clearTimeout(soon.current);
    soon.current = window.setTimeout(() => { qc.invalidateQueries({ queryKey: ["book"] }); qc.invalidateQueries({ queryKey: ["funds"] }); }, 700);
  }, [qc]);

  // a rejected login token anywhere means the session query should re-check
  useEffect(() => {
    const h = () => qc.invalidateQueries({ queryKey: ["session"] });
    window.addEventListener("session-lost", h);
    return () => window.removeEventListener("session-lost", h);
  }, [qc]);

  // live feed from the server (order updates from Angel One arrive here)
  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;
    const connect = () => {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + addr("/live"));
      ws.onmessage = (m) => {
        let v: any;
        try { v = JSON.parse(m.data); } catch { return; }
        if (v.type === "log") log(v.level === "warn" ? "warn" : v.level, v.text);
        else if (v.type === "ws") setLive(!!v.connected);
        else if (v.type === "feedws") setFeedLive(!!v.connected);
        else if (v.type === "ticks") pushTicks(v.t);
        else if (v.type === "notice") { push({ good: !!v.good, title: v.title, message: v.message, hint: v.hint }); log(v.good ? "ok" : "warn", `${v.title}. ${v.message}`); refresh(); }
        else if (v.type === "session") { qc.invalidateQueries({ queryKey: ["session"] }); refresh(); }
        else if (v.type === "order") {
          log(v.code === "AB05" ? "ok" : v.code === "AB03" ? "error" : v.code === "AB02" || v.code === "AB07" ? "warn" : "info", v.summary);
          if (v.code === "AB03" && v.reason)
            push({ good: false, title: "Order rejected: " + v.reason.title, message: v.reason.message, hint: v.reason.hint, broker: v.reason.broker });
          if (v.order) patchOrder(v.order); else refresh();
        }
      };
      ws.onclose = () => { setLive(false); if (!closed) timer = window.setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; clearTimeout(timer); ws?.close(); };
  }, [qc, log, push, refresh, patchOrder]);

  const value = useMemo<Ctx>(
    () => ({ session: session.data, loggedIn, live: live || !!session.data?.wsConnected, feedLive: feedLive || !!session.data?.feedConnected, logs, toasts, log, fail, good, dismiss, refresh }),
    [session.data, loggedIn, live, feedLive, logs, toasts, log, fail, good, dismiss, refresh],
  );
  return <C.Provider value={value}>{children}</C.Provider>;
}

export type { ApiError };
