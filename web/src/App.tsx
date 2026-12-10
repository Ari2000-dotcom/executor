import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Bell, Briefcase, LayoutDashboard, ListOrdered, LogIn, LogOut, Banknote, CircleCheck, CircleMinus, RefreshCw, Target, Users, Wallet, type LucideIcon } from "lucide-react";
import { api, asError, getAccount, inr, type Issue } from "./api";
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
import Tooltips from "./components/Tooltips";
import { LoginDialog } from "./components/Dialogs";
import Clock from "./components/Clock";
import DisplayMenu from "./components/DisplayMenu";
import AccountSwitcher from "./components/AccountSwitcher";
import Alerts from "./components/Alerts";
import Logo from "./components/Logo";
import { LiveMtm } from "./components/Mtm";

type Page = "trade" | "desk" | "orders" | "positions" | "gtt" | "account" | "accounts";
const KEY = "ex-page";

/** A live connection as a word with a tick, or a warning while it is not. */
function Feed({ on, ok, label, tip }: { on: boolean; ok: boolean; label: string; tip: string }) {
  const Icon = !on ? CircleMinus : ok ? CircleCheck : RefreshCw;
  return (
    <span className="state" title={`${tip}: ${!on ? "off, log in first" : ok ? "connected" : "reconnecting"}`}>
      <Icon size={14} aria-hidden className={!on ? "text-faint" : ok ? "text-up" : "animate-spin text-warn-ink"} />
      <span className={`feed-word ${on && !ok ? "text-warn-ink" : "text-text"}`}>{label}</span>
    </span>
  );
}

export default function App() {
  const { loggedIn, session, live, feedLive, logs, fail, log, refresh } = useApp();
  const qc = useQueryClient();
  const [page, setPage] = useState<Page>(() => {
    const saved = localStorage.getItem(KEY) as Page;
    return ["trade", "desk", "orders", "positions", "gtt", "account", "accounts"].includes(saved) ? saved : "trade";
  });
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
  const errs = logs.filter((l) => l.level === "error").length;

  // an alert takes you to what it is about: the position's row, or the order book
  const showIssue = (i: Issue) => {
    const p = book.data?.positions.find((x) => x.symbol === i.symbol);
    if (!p) return go("orders");
    go("positions");
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("ex-focus", { detail: p.key })), 60);
  };

  const links: { id: Page; label: string; icon: LucideIcon; tip: string; badge?: string; }[] = [
    { id: "trade", icon: ArrowUpDown, tip: "Place a new order", label: "Trade" },
    { id: "desk", icon: LayoutDashboard, tip: "Positions and orders on one screen", label: "Desk" },
    { id: "orders", icon: ListOrdered, tip: "Today's orders, by the hour", label: "Orders", badge: openOrders ? String(openOrders) : undefined },
    { id: "positions", icon: Briefcase, tip: "Open and closed positions", label: "Positions", badge: openPos ? String(openPos) : undefined },
    { id: "gtt", icon: Target, tip: "Rules that wait at Angel One", label: "GTT" },
    { id: "account", icon: Wallet, tip: "Funds, trades and holdings", label: "Account" },
    { id: "accounts", icon: Users, tip: "Your Angel One accounts", label: "Accounts", badge: accts.length > 1 ? String(accts.length) : undefined },
  ];

  const logout = async () => {
    try { await api.logout(); qc.clear(); refresh(); } catch (e) { fail(asError(e)); }
  };

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="titlebar">
        <div className="brand"><Logo /></div>
        <div className="brand-text flex items-center gap-2.5 leading-none">
          <span className="flex flex-col gap-1">
            <span className="text-[14px] font-semibold tracking-[-0.01em] text-bright">Executor</span>
            <span className="text-[11px] text-muted">Angel One</span>
          </span>
          <span className="mx-1 h-5 w-px bg-line-strong" />
          {(() => {
            const here = links.find((l) => l.id === page)!;
            return <span key={page} className="crumb flex items-center gap-2 text-[13px] font-medium text-bright"><here.icon size={15} aria-hidden className="text-buy" />{here.label}</span>;
          })()}
        </div>
        <div className="flex-1" />

        <div className="flex items-center gap-2">
          {accts.length > 1 && <AccountSwitcher accounts={accts} active={active} />}
          {loggedIn && funds.data && (
            <span className="cash-chip top-chip" title="Cash available to trade"><Banknote size={14} aria-hidden className="text-muted" /><span className="text-muted">Cash</span><span className="num font-medium text-bright">{inr(funds.data.cash)}</span></span>
          )}
          <span className="feed-chip top-chip !gap-3">
            <Feed on={loggedIn} ok={live} label="Orders" tip="Order updates from Angel One" />
            <Feed on={loggedIn} ok={feedLive} label="Prices" tip="Live prices from Angel One" />
          </span>
        </div>
        {loggedIn && book.data && book.data.positions.length > 0 && <div className="flex items-center px-2"><LiveMtm positions={book.data.positions} /></div>}

        <div className="flex items-center gap-1.5">
          <Alerts issues={book.data?.issues ?? []} onShow={showIssue} />
          <DisplayMenu />
          <div className="relative flex items-center" ref={feedBox}>
            <button type="button" className="icon-btn relative" onClick={() => setFeed((x) => !x)} title={errs ? `Activity: ${errs} error${errs > 1 ? "s" : ""}` : "Activity"} aria-label="Activity">
              <Bell size={15} aria-hidden />{errs > 0 && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-down" />}
            </button>
            {feed && (
              <div className="pop panel absolute right-0 top-full z-30 mt-1 w-[460px] max-w-[92vw] whitespace-normal !border-line-strong shadow-pop">
                <div className="panel-head"><span className="sect">Activity</span></div>
                <div className="max-h-[360px] space-y-1.5 overflow-y-auto p-3">
                  {logs.length === 0 && <div className="py-6 text-center text-[13px] text-muted">Nothing yet.</div>}
                  {logs.map((l) => (
                    <div key={l.id} className="flex gap-2 text-xs">
                      <span className="num w-[64px] shrink-0 text-muted">{l.t}</span>
                      <span className={l.level === "error" ? "text-down" : l.level === "ok" ? "text-up" : l.level === "warn" ? "text-warn-ink" : "text-ink2"}>{l.msg}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          {loggedIn ? (
            <button type="button" className="icon-btn" onClick={logout} title={`Log out ${session?.client ?? ""}`} aria-label="Log out"><LogOut size={15} aria-hidden /></button>
          ) : (
            <button className="btn-primary btn-sm" onClick={() => setLogin(true)}><LogIn size={13} aria-hidden />Log in</button>
          )}
        </div>
      </header>

      <SquareOffAlert data={squareOff.data} failed={squareOff.isError} onShow={() => go("positions")} />

      <div className="workbench">
        <nav className="rail" aria-label="Pages">
          <span className="rail-mark" aria-hidden style={{ transform: `translateY(calc(var(--rail-h) * ${links.findIndex((l) => l.id === page)}))` }} />
          {links.map((l) => (
            <button key={l.id} type="button" title={l.tip} onClick={() => go(l.id)} aria-current={page === l.id ? "page" : undefined} className={page === l.id ? "on" : ""}>
              <l.icon size={18} aria-hidden />
              <span className="rail-label">{l.label}</span>
              {l.badge && <span className={`count ${l.id === "orders" ? "warn" : l.id === "accounts" ? "quiet" : ""}`}>{l.badge}</span>}
            </button>
          ))}
        </nav>
        <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {visited.includes("trade") && <div className="h-full overflow-y-auto" hidden={page !== "trade"}><TradePage onLogin={() => setLogin(true)} /></div>}
          {visited.includes("desk") && <div className="h-full" hidden={page !== "desk"}><DeskPage /></div>}
          {visited.includes("orders") && <div className="h-full" hidden={page !== "orders"}><OrdersPage shown={page === "orders"} /></div>}
          {visited.includes("positions") && <div className="h-full" hidden={page !== "positions"}><PositionsPage shown={page === "positions"} /></div>}
          {visited.includes("gtt") && <div className="h-full" hidden={page !== "gtt"}><GttPage /></div>}
          {visited.includes("account") && <div className="h-full overflow-y-auto" hidden={page !== "account"}><AccountPage /></div>}
          {visited.includes("accounts") && <div className="h-full overflow-y-auto" hidden={page !== "accounts"}><AccountsPage /></div>}
        </main>
      </div>
      <footer className="statusbar num flex h-6 shrink-0 items-center gap-4 whitespace-nowrap bg-status px-3 text-[11px] text-status-ink">
        <span>{session?.publicIp ? `Public IP ${session.publicIp}` : `Local IP ${session?.localIp ?? ""}`}</span>
        <span className="status-extra">{session ? `${session.scrips.toLocaleString("en-IN")} contracts loaded` : ""}</span>
        {flat && <span className="whitespace-nowrap text-up">All positions zero</span>}
        <span className="flex-1" />
        {!session?.proxy ? <span>Orders go straight to the exchange</span>
          : session.proxy.problem ? <span className="text-down" title={session.proxy.problem}>Order proxy problem: {session.proxy.problem}</span>
          : <span className="text-up">{session.proxy.checked ? `Orders go through your proxy, from ${session.proxy.ip}` : "Checking the order proxy"}</span>}
        <Clock />
      </footer>
      {login && <LoginDialog onClose={() => setLogin(false)} />}
      <Toasts />
      <Tooltips />
    </div>
  );
}
