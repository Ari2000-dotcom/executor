import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, getAccount, inr, setAccount, sgn } from "./api";
import { useApp } from "./store";
import { useAccounts, useBook, useFunds, useSquareOff } from "./hooks";
import SquareOffAlert from "./components/SquareOffAlert";
import TradePage from "./pages/TradePage";
import DeskPage from "./pages/DeskPage";
import OrdersPage from "./pages/OrdersPage";
import PositionsPage from "./pages/PositionsPage";
import AccountPage from "./pages/AccountPage";
import AccountsPage from "./pages/AccountsPage";
import GttPage from "./pages/GttPage";
import Toasts from "./components/Toasts";
import { LoginDialog } from "./components/Dialogs";

type Page = "trade" | "desk" | "orders" | "positions" | "gtt" | "account" | "accounts";
const KEY = "ex-page";

export default function App() {
  const { loggedIn, session, live, feedLive, logs, fail, log, refresh } = useApp();
  const qc = useQueryClient();
  const [page, setPage] = useState<Page>(() => (localStorage.getItem(KEY) as Page) || "trade");
  const [visited, setVisited] = useState<Page[]>([page]);
  const [login, setLogin] = useState(false);
  const [feed, setFeed] = useState(false);
  const feedBox = useRef<HTMLDivElement>(null);
  const book = useBook(), funds = useFunds();
  const accts = useAccounts().data ?? [];
  const squareOff = useSquareOff();
  const flat = !!squareOff.data?.due && !squareOff.isError && !squareOff.data.open.length && !squareOff.data.unchecked.length;
  const active = getAccount();

  const go = (p: Page) => { setPage(p); setVisited((v) => (v.includes(p) ? v : [...v, p])); localStorage.setItem(KEY, p); };
  useEffect(() => {
    const h = (e: MouseEvent) => { if (feedBox.current && !feedBox.current.contains(e.target as Node)) setFeed(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const openOrders = (book.data?.orders ?? []).filter((o) => o._open).length;
  const openPos = (book.data?.positions ?? []).filter((p) => p.open).length;
  const total = book.data?.total ?? 0;
  const danger = book.data?.danger ?? 0, warn = book.data?.warn ?? 0;
  const errs = logs.filter((l) => l.level === "error").length;

  const links: { id: Page; label: string; badge?: string; alert?: "danger" | "warn" }[] = [
    { id: "trade", label: "Trade" },
    { id: "desk", label: "Desk", alert: danger ? "danger" : warn ? "warn" : undefined },
    { id: "orders", label: "Orders", badge: openOrders ? String(openOrders) : undefined },
    { id: "positions", label: "Positions", badge: openPos ? String(openPos) : undefined },
    { id: "gtt", label: "GTT" },
    { id: "account", label: "Account" },
    { id: "accounts", label: "Accounts", badge: accts.length > 1 ? String(accts.length) : undefined },
  ];

  const logout = async () => {
    try { await api.logout(); qc.clear(); refresh(); } catch (e) { fail(asError(e)); }
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="flex h-[52px] shrink-0 items-center gap-6 whitespace-nowrap border-b border-line bg-side px-5">
        <div className="flex items-center gap-2 text-[15px] text-bright" style={{ fontWeight: 500, letterSpacing: "-0.01em" }}>
          <span className="inline-block h-2.5 w-2.5 rounded-[3px] bg-accent" />Executor
        </div>
        {accts.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-muted" title="Everything on every page below is for this account">
            Account
            <select className="input !h-[30px] !w-auto !py-0 text-[13px] text-bright" value={accts.some((a) => a.id === active) ? active : "main"} onChange={(e) => setAccount(e.target.value)}>
              {accts.map((a) => <option key={a.id} value={a.id}>{a.label}{a.loggedIn ? "" : " (not logged in)"}</option>)}
            </select>
          </label>
        )}
        <nav className="flex h-full items-stretch gap-1">
          {links.map((l) => (
            <button key={l.id} onClick={() => go(l.id)}
              className={`relative flex items-center gap-1.5 px-3 text-[13px] transition-colors ${page === l.id ? "text-bright" : "text-muted hover:text-text"}`}>
              {l.label}
              {l.badge && <span className="rounded-full bg-accent-press px-1.5 py-px text-[10px] leading-none text-white">{l.badge}</span>}
              {l.alert && <span title="The checker found something to look at" className={`h-2 w-2 rounded-full ${l.alert === "danger" ? "bg-down" : "bg-warn-ink"}`} />}
              {page === l.id && <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-t bg-accent" />}
            </button>
          ))}
        </nav>
        <div className="flex-1" />

        {loggedIn && funds.data && (
          <div className="hidden items-center gap-5 text-xs md:flex">
            <span className="text-muted">Cash <span className="num text-text">Rs {inr(funds.data.cash)}</span></span>
            {book.data && book.data.positions.length > 0 &&
              <span className="text-muted">P&amp;L <span className={`num ${total >= 0 ? "text-up" : "text-down"}`}>{sgn(total)}</span></span>}
          </div>
        )}
        <div className="flex items-center gap-4 text-xs text-muted">
          <span className="flex items-center gap-1.5" title="Order updates arrive from Angel One the moment the exchange answers">
            <span className={`h-2 w-2 rounded-full ${!loggedIn ? "bg-[#555]" : live ? "bg-up" : "bg-warn-ink"}`} />
            {!loggedIn ? "Orders off" : live ? "Orders live" : "Orders reconnecting"}
          </span>
          <span className="flex items-center gap-1.5" title="Prices stream from Angel One's market data feed">
            <span className={`h-2 w-2 rounded-full ${!loggedIn ? "bg-[#555]" : feedLive ? "bg-up" : "bg-warn-ink"}`} />
            {!loggedIn ? "Prices off" : feedLive ? "Prices live" : "Prices reconnecting"}
          </span>
        </div>

        <div className="relative" ref={feedBox}>
          <button className="btn-ghost !px-2.5 !py-1.5 text-xs" onClick={() => setFeed((x) => !x)}>
            Activity{errs > 0 && <span className="rounded-full bg-down/20 px-1.5 text-[10px] text-down">{errs}</span>}
          </button>
          {feed && (
            <div className="pop absolute right-0 top-full z-30 mt-2 w-[460px] max-w-[92vw] rounded-[10px] border border-line-input bg-panel p-3 shadow-2xl">
              <div className="sect mb-2">Activity</div>
              <div className="max-h-[360px] space-y-1.5 overflow-y-auto">
                {logs.length === 0 && <div className="py-6 text-center text-[13px] text-muted">Nothing yet.</div>}
                {logs.map((l) => (
                  <div key={l.id} className="flex gap-2 text-xs">
                    <span className="num w-[56px] shrink-0 text-muted">{l.t}</span>
                    <span className={l.level === "error" ? "text-down" : l.level === "ok" ? "text-up" : l.level === "warn" ? "text-warn-ink" : "text-ink2"}>{l.msg}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {loggedIn ? (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted">{session?.client}</span>
            <button className="btn-ghost !py-1.5 text-xs" onClick={logout}>Log out</button>
          </div>
        ) : (
          <button className="btn-primary !py-1.5" onClick={() => setLogin(true)}>Log in</button>
        )}
      </header>

      <SquareOffAlert data={squareOff.data} failed={squareOff.isError} onShow={() => go("positions")} />

      <main className="min-h-0 flex-1 overflow-hidden">
        {visited.includes("trade") && <div className="h-full overflow-y-auto" hidden={page !== "trade"}><TradePage onLogin={() => setLogin(true)} /></div>}
        {visited.includes("desk") && <div className="h-full" hidden={page !== "desk"}><DeskPage /></div>}
        {visited.includes("orders") && <div className="h-full" hidden={page !== "orders"}><OrdersPage /></div>}
        {visited.includes("positions") && <div className="h-full" hidden={page !== "positions"}><PositionsPage /></div>}
        {visited.includes("gtt") && <div className="h-full" hidden={page !== "gtt"}><GttPage /></div>}
        {visited.includes("account") && <div className="h-full overflow-y-auto" hidden={page !== "account"}><AccountPage /></div>}
        {visited.includes("accounts") && <div className="h-full overflow-y-auto" hidden={page !== "accounts"}><AccountsPage /></div>}
      </main>
      <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-side px-4 text-[11px] text-muted">
        <span>{session?.publicIp ? `Public IP ${session.publicIp}` : `Local IP ${session?.localIp ?? ""}`}</span>
        <span>{session ? `${session.scrips.toLocaleString("en-IN")} contracts loaded` : ""}</span>
        {flat && <span className="whitespace-nowrap text-up">All positions zero</span>}
        <span className="flex-1" />
        {!session?.proxy ? <span>Orders go straight to the exchange</span>
          : session.proxy.problem ? <span className="text-down" title={session.proxy.problem}>Order proxy problem: {session.proxy.problem}</span>
          : <span className="text-up">{session.proxy.checked ? `Orders go through your proxy, from ${session.proxy.ip}` : "Checking the order proxy"}</span>}
      </footer>
      {login && <LoginDialog onClose={() => setLogin(false)} />}
      <Toasts />
    </div>
  );
}
