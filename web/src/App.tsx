import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import Banknote from "lucide-solid/icons/banknote";
import Briefcase from "lucide-solid/icons/briefcase";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleMinus from "lucide-solid/icons/circle-minus";
import LayoutDashboard from "lucide-solid/icons/layout-dashboard";
import ListOrdered from "lucide-solid/icons/list-ordered";
import LogIn from "lucide-solid/icons/log-in";
import LogOut from "lucide-solid/icons/log-out";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Target from "lucide-solid/icons/target";
import Users from "lucide-solid/icons/users";
import Wallet from "lucide-solid/icons/wallet";
import Zap from "lucide-solid/icons/zap";
import Table2 from "lucide-solid/icons/table-2";
import type { LucideIcon } from "lucide-solid";
import { api, asError, brokerName, getAccount, inr, isKite, isKotak, type Issue } from "./api";
import { useApp } from "./store";
import { queryClient as qc } from "./query";
import { useAccounts, useBook, useFunds, useSquareOff } from "./hooks";
import { Screen } from "./screen";
import SquareOffAlert from "./components/SquareOffAlert";
import TradePage from "./pages/TradePage";
import DeskPage from "./pages/DeskPage";
import OrdersPage from "./pages/OrdersPage";
import PositionsPage from "./pages/PositionsPage";
import AccountPage from "./pages/AccountPage";
import AccountsPage from "./pages/AccountsPage";
import GttPage from "./pages/GttPage";
import KitePage from "./pages/KitePage";
import KotakPage from "./pages/KotakPage";
import ChainPage from "./pages/ChainPage";
import ScreenerPage from "./pages/ScreenerPage";
import OrderWindows from "./components/OrderWindows";
import ShieldCheck from "lucide-solid/icons/shield-check";
import { useScreener } from "./hooks";
import { screenRows } from "./screener";
import Toasts from "./components/Toasts";
import NotificationCenter from "./components/NotificationCenter";
import PrivacySwitch from "./components/PrivacySwitch";
import { useRiskLog } from "./riskLog";
import Tooltips from "./components/Tooltips";
import { LoginDialog } from "./components/Dialogs";
import Clock from "./components/Clock";
import Shortcuts from "./components/Shortcuts";
import IndexStrip from "./components/IndexStrip";
import DisplayMenu from "./components/DisplayMenu";
import AccountSwitcher from "./components/AccountSwitcher";
import Alerts from "./components/Alerts";
import Logo from "./components/Logo";
import DayPanel from "./components/DayPanel";

// the Zerodha page is there only for a Zerodha account
type Page = "trade" | "desk" | "orders" | "positions" | "gtt" | "account" | "accounts" | "kite" | "kotak" | "chain" | "screener";
// each broker has its own extras page; Kotak Neo's API has no GTT, so that page is left out there
const PAGES: Page[] = (["chain", "trade", "desk", "orders", "positions", "gtt", "account", "accounts", ...(isKite ? ["kite"] : []), ...(isKotak ? ["kotak"] : []), "screener"] as Page[])
  .filter((p) => !(isKotak && p === "gtt"));
const KEY = "ex-page";

/** A live connection as a word with a tick, or a warning while it is not. */
function Feed(props: { on: boolean; ok: boolean; label: string; tip: string }) {
  const icon = () => (!props.on ? CircleMinus : props.ok ? CircleCheck : RefreshCw);
  return (
    <span class="state" title={`${props.tip}: ${!props.on ? "off, log in first" : props.ok ? "connected" : "reconnecting"}`}>
      <Dynamic component={icon()} size={14} class={!props.on ? "text-faint" : props.ok ? "text-up" : "animate-spin text-warn-ink"} />
      <span class={`feed-word ${props.on && !props.ok ? "text-warn-ink" : "text-text"}`}>{props.label}</span>
    </span>
  );
}

export default function App() {
  const app = useApp();
  const saved = localStorage.getItem(KEY) as Page;
  const first: Page = PAGES.includes(saved) ? saved : "chain";
  const [page, setPage] = createSignal<Page>(first);
  const [visited, setVisited] = createSignal<Page[]>([first]);
  const [login, setLogin] = createSignal(false);
  // The four trading screens are built quietly after start, so even the first visit is immediate.
  const warm = window.setTimeout(() => setVisited((v) => [...new Set<Page>([...v, "chain", "trade", "desk", "orders", "positions"])]), 600);
  onCleanup(() => clearTimeout(warm));
  const book = useBook(), funds = useFunds();
  const accountsQ = useAccounts();
  const accts = () => accountsQ.data ?? [];
  const squareOff = useSquareOff();
  const screen = useScreener();
  const unsafe = createMemo(() => screenRows(screen.data ?? []).filter((r) => r.rank < 2).length);
  const flat = () => !!squareOff.data?.due && !squareOff.isError && !squareOff.data.open.length && !squareOff.data.unchecked.length;
  const active = getAccount();

  const go = (p: Page) => { setVisited((v) => (v.includes(p) ? v : [...v, p])); setPage(p); localStorage.setItem(KEY, p); };
  useRiskLog(() => book.data?.issues, () => squareOff.data, () => screen.data);

  // 1 to 7 change screen and / finds an instrument. Never while typing, nor with a dialog or side panel open.
  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable]") || [...document.querySelectorAll('[role="dialog"]')].some((d) => !d.closest(".screen.off"))) return;
    const to = PAGES[Number(e.key) - 1];
    if (to) { e.preventDefault(); go(to); }
    else if (e.key === "/") {
      e.preventDefault(); go("trade");
      window.setTimeout(() => document.querySelector<HTMLInputElement>('input[aria-label="Search instrument"]')?.focus(), 30);
    }
  };
  window.addEventListener("keydown", key);
  onCleanup(() => window.removeEventListener("keydown", key));

  const openOrders = createMemo(() => (book.data?.orders ?? []).filter((o) => o._open).length);
  const openPos = createMemo(() => (book.data?.positions ?? []).filter((p) => p.open).length);

  // an alert takes you to what it is about: the position's row, or the order book
  const showIssue = (i: Issue) => {
    const p = book.data?.positions.find((x) => x.symbol === i.symbol);
    if (!p) return go("orders");
    go("positions");
    window.setTimeout(() => window.dispatchEvent(new CustomEvent("ex-focus", { detail: p.key })), 60);
  };

  const links: { id: Page; label: string; icon: LucideIcon; tip: string; badge: () => string | undefined }[] = ([
    { id: "chain", icon: Table2, tip: "Option chain with your positions on it", label: "Executor", badge: () => undefined },
    { id: "trade", icon: ArrowUpDown, tip: "Place a new order", label: "Trade", badge: () => undefined },
    { id: "desk", icon: LayoutDashboard, tip: "Positions and orders on one screen", label: "Desk", badge: () => undefined },
    { id: "orders", icon: ListOrdered, tip: "Today's orders, by the hour", label: "Orders", badge: () => (openOrders() ? String(openOrders()) : undefined) },
    { id: "positions", icon: Briefcase, tip: "Open and closed positions", label: "Positions", badge: () => (openPos() ? String(openPos()) : undefined) },
    { id: "gtt", icon: Target, tip: `Rules that wait at ${brokerName}`, label: "GTT", badge: () => undefined },
    { id: "account", icon: Wallet, tip: "Funds, trades and holdings", label: "Account", badge: () => undefined },
    { id: "accounts", icon: Users, tip: "Your broker accounts", label: "Accounts", badge: () => (accts().length > 1 ? String(accts().length) : undefined) },
    ...(isKite ? [{ id: "kite" as const, icon: Zap, tip: "Zerodha extras: order types, alerts, quotes, history, margins, funds", label: "Kite", badge: () => undefined }] : []),
    ...(isKotak ? [{ id: "kotak" as const, icon: Zap, tip: "Kotak Neo extras: quotes, history, option chain, order trail", label: "Kotak", badge: () => undefined }] : []),
    { id: "screener", icon: ShieldCheck, tip: "Stop losses of every account, checked all the time", label: "Screener", badge: () => (unsafe() ? String(unsafe()) : undefined) },
  ] as { id: Page; label: string; icon: LucideIcon; tip: string; badge: () => string | undefined }[]).filter((l) => !(isKotak && l.id === "gtt"));
  const here = () => links.find((l) => l.id === page())!;

  const logout = async () => {
    try { await api.logout(); qc.clear(); app.refresh(); } catch (e) { app.fail(asError(e)); }
  };

  return (
    <div class="flex h-full flex-col bg-bg">
      <header class="titlebar">
        <div class="brand"><Logo /></div>
        <div class="brand-text flex items-center gap-2.5 leading-none">
          <span class="flex flex-col gap-1">
            <span class="text-[14px] font-semibold tracking-[-0.01em] text-bright">Executor</span>
            <span class="text-[11px] text-muted">{brokerName}</span>
          </span>
          <span class="mx-1 h-5 w-px bg-line-strong" />
          <Show when={page()} keyed>{(_) => <span class="crumb flex items-center gap-2 text-[13px] font-medium text-bright"><Dynamic component={here().icon} size={15} class="text-buy" />{here().label}</span>}</Show>
        </div>
        <div class="flex-1" />

        <div class="flex items-center gap-2">
          <Show when={accts().length > 1}><AccountSwitcher accounts={accts()} active={active} /></Show>
          <Show when={app.loggedIn && funds.data}>
            <span class="cash-chip top-chip" title="Cash available to trade"><Banknote size={14} class="text-muted" /><span class="text-muted">Cash</span><span class="num font-medium text-bright">{inr(funds.data!.cash)}</span></span>
          </Show>
          <span class="feed-chip top-chip !gap-3">
            <Feed on={app.loggedIn} ok={app.live} label="Orders" tip={`Order updates from ${brokerName}`} />
            <Feed on={app.loggedIn} ok={app.feedLive} label="Prices" tip={`Live prices from ${brokerName}`} />
          </span>
        </div>
        <Show when={app.loggedIn && book.data && book.data.positions.length > 0}><div class="flex items-center px-2"><DayPanel positions={book.data!.positions} /></div></Show>

        <div class="flex items-center gap-1.5">
          <Alerts issues={book.data?.issues ?? []} onShow={showIssue} />
          <PrivacySwitch />
          <DisplayMenu />
          <NotificationCenter />
          <Show when={app.loggedIn} fallback={<button class="btn-primary btn-sm" onClick={() => setLogin(true)}><LogIn size={13} />Log in</button>}>
            <button type="button" class="icon-btn" onClick={logout} title={`Log out ${app.session?.client ?? ""}`} aria-label="Log out"><LogOut size={15} /></button>
          </Show>
        </div>
      </header>

      <SquareOffAlert data={squareOff.data} failed={squareOff.isError} onShow={() => go("positions")} />

      <div class="workbench">
        <nav class="rail" aria-label="Pages">
          <span class="rail-mark" aria-hidden="true" style={{ transform: `translateY(calc(var(--rail-h) * ${PAGES.indexOf(page())}))` }} />
          <For each={links}>
            {(l, i) => (
              <button type="button" title={`${l.tip}\nKey ${i() + 1}${l.id === "trade" ? " · / to search" : ""}`} onPointerDown={(e) => e.button === 0 && go(l.id)} onClick={() => go(l.id)} aria-current={page() === l.id ? "page" : undefined} class={page() === l.id ? "on" : ""}>
                <Dynamic component={l.icon} size={18} />
                <span class="rail-label">{l.label}</span>
                <Show when={l.badge()}><span class={`count ${l.id === "orders" || l.id === "screener" ? "warn" : l.id === "accounts" ? "quiet" : ""}`}>{l.badge()}</span></Show>
              </button>
            )}
          </For>
        </nav>
        <main class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <Show when={visited().includes("trade")}><Screen on={page() === "trade"} class="overflow-y-auto"><TradePage onLogin={() => setLogin(true)} /></Screen></Show>
          <Show when={visited().includes("chain")}><Screen on={page() === "chain"} class="overflow-y-auto"><ChainPage /></Screen></Show>
          <Show when={visited().includes("screener")}><Screen on={page() === "screener"}><ScreenerPage /></Screen></Show>
          <Show when={visited().includes("desk")}><Screen on={page() === "desk"}><DeskPage /></Screen></Show>
          <Show when={visited().includes("orders")}><Screen on={page() === "orders"}><OrdersPage /></Screen></Show>
          <Show when={visited().includes("positions")}><Screen on={page() === "positions"}><PositionsPage /></Screen></Show>
          <Show when={!isKotak && visited().includes("gtt")}><Screen on={page() === "gtt"}><GttPage /></Screen></Show>
          <Show when={visited().includes("account")}><Screen on={page() === "account"} class="overflow-y-auto"><AccountPage /></Screen></Show>
          <Show when={isKite && visited().includes("kite")}><Screen on={page() === "kite"} class="overflow-y-auto"><KitePage /></Screen></Show>
          <Show when={isKotak && visited().includes("kotak")}><Screen on={page() === "kotak"} class="overflow-y-auto"><KotakPage /></Screen></Show>
          <Show when={visited().includes("accounts")}><Screen on={page() === "accounts"} class="overflow-y-auto"><AccountsPage /></Screen></Show>
        </main>
      </div>
      <footer class="statusbar num flex h-6 shrink-0 items-center gap-4 whitespace-nowrap bg-status px-3 text-[11px] text-status-ink">
        <span>{app.session?.publicIp ? `Public IP ${app.session.publicIp}` : `Local IP ${app.session?.localIp ?? ""}`}</span>
        <span class="status-extra">{app.session ? `${app.session.scrips.toLocaleString("en-IN")} contracts loaded` : ""}</span>
        <Show when={flat()}><span class="whitespace-nowrap text-up">All positions zero</span></Show>
        <IndexStrip />
        <span class="flex-1" />
        <Show when={app.session?.proxy} fallback={<span>Orders go straight to the exchange</span>}>
          {app.session!.proxy!.problem ? <span class="text-down" title={app.session!.proxy!.problem!}>Order proxy problem: {app.session!.proxy!.problem}</span>
            : <span class="text-up">{app.session!.proxy!.checked ? `Orders go through your proxy, from ${app.session!.proxy!.ip}` : "Checking the order proxy"}</span>}
        </Show>
        <Shortcuts />
        <Clock />
      </footer>
      <OrderWindows onLogin={() => setLogin(true)} />
      <Show when={login()}><LoginDialog onClose={() => setLogin(false)} /></Show>
      <Toasts />
      <Tooltips />
    </div>
  );
}
