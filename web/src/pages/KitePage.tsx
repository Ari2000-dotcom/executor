// What Zerodha offers beyond the screens shared with Angel One. Kite Connect v3: https://kite.trade/docs/connect/v3/
import { createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import BellRing from "lucide-solid/icons/bell-ring";
import ChartColumn from "lucide-solid/icons/chart-column";
import Coins from "lucide-solid/icons/coins";
import ListTree from "lucide-solid/icons/list-tree";
import PiggyBank from "lucide-solid/icons/piggy-bank";
import Wallet from "lucide-solid/icons/wallet";
import Zap from "lucide-solid/icons/zap";
import KiteOrder, { type Preset } from "./kite/Order";
import KiteAlerts from "./kite/Alerts";
import KiteMarket from "./kite/Market";
import KiteHoldings from "./kite/Holdings";
import KiteMargins from "./kite/Margins";
import KiteHistory from "./kite/History";
import KiteFunds from "./kite/MutualFunds";
import { useApp } from "../store";
import { Empty } from "../components/ui";

const TABS = [
  { id: "order", label: "Special order", icon: Zap },
  { id: "alerts", label: "Alerts", icon: BellRing },
  { id: "market", label: "Quote and history", icon: ChartColumn },
  { id: "holdings", label: "Sell holdings", icon: Coins },
  { id: "margins", label: "Margins and charges", icon: Wallet },
  { id: "orders", label: "Order trail", icon: ListTree },
  { id: "mf", label: "Mutual funds", icon: PiggyBank },
] as const;
type Tab = (typeof TABS)[number]["id"];

export default function KitePage() {
  const app = useApp();
  const [tab, setTab] = createSignal<Tab>("order");
  // an auction picked under "Sell holdings" opens in the order form
  const [preset, setPreset] = createSignal<Preset | null>(null);
  const sellInAuction = (p: Preset) => { setPreset(p); setTab("order"); };
  const view = { order: () => <KiteOrder preset={preset()} />, alerts: () => <KiteAlerts />, market: () => <KiteMarket />, holdings: () => <KiteHoldings onAuction={sellInAuction} />, margins: () => <KiteMargins />, orders: () => <KiteHistory />, mf: () => <KiteFunds /> };
  return (
    <div class="page flex min-h-full flex-col p-1.5">
      <section class="panel flex flex-col">
        <header class="pane-strip">
          <div class="pane-tabs" role="tablist">
            <For each={TABS}>{(t) => <button type="button" role="tab" aria-selected={tab() === t.id} class="pane-tab" onClick={() => setTab(t.id)}><Dynamic component={t.icon} size={14} />{t.label}</button>}</For>
          </div>
        </header>
        <div class="p-3">
          <Show when={app.loggedIn} fallback={<Empty>Log in to Zerodha to use these.</Empty>}>
            <Dynamic component={view[tab()]} />
          </Show>
        </div>
      </section>
    </div>
  );
}
