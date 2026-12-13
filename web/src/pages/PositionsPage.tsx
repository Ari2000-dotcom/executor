import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import { useApp } from "../store";
import { useShown } from "../screen";
import { useAccounts, useBook } from "../hooks";
import { useAllBooks, useMulti } from "../multi";
import { useOrderActions } from "../components/OrderActions";
import PositionPanel from "../components/PositionPanel";
import AccountRail from "../components/AccountRail";
import ScopeSwitch from "../components/ScopeSwitch";
import BulkDialog from "../components/BulkDialog";
import { Empty } from "../components/ui";

const PAGE = "page mx-auto flex h-full max-w-[2000px] p-1.5";

export default function PositionsPage() {
  const accounts = useAccounts();
  const multi = useMulti();
  return <Show when={multi().all && (accounts.data?.length ?? 0) > 1} fallback={<One />}><Several /></Show>;
}

function One() {
  const app = useApp();
  const q = useBook();
  createEffect(() => { const e = q.error; if (e) untrack(() => app.fail(e)); });
  const positions = createMemo(() => q.data?.positions ?? []);
  const acts = useOrderActions(positions);
  return (
    <div class={`${PAGE} flex-col`}>
      <Show when={!q.isLoading} fallback={<Empty>Loading...</Empty>}>
        <PositionPanel id="positions" fill lead={<ScopeSwitch />} positions={positions()} loggedIn={app.loggedIn} on={acts.positions} onExitAll={acts.askExitAll} />
      </Show>
      <acts.Dialogs />
    </div>
  );
}

function Several() {
  const shown = useShown();
  const accountsQ = useAccounts();
  const accounts = createMemo(() => accountsQ.data ?? []);
  const all = useAllBooks(accounts, shown);
  const acts = useOrderActions(() => all.positions);
  const [bulk, setBulk] = createSignal(false);
  return (
    <div class={`${PAGE} gap-1.5`}>
      <AccountRail accounts={accounts()} chosen={all.chosen} state={all.state} every={all.every} show="positions" />
      <div class="flex min-w-0 flex-1 flex-col">
        <PositionPanel id="positions-all" fill lead={<ScopeSwitch />} multi={{ money: all.money, accounts: all.chosen.length }} positions={all.positions} loggedIn={all.chosen.length > 0}
          on={acts.positions} onExitAll={() => setBulk(true)} />
      </div>
      <acts.Dialogs />
      <Show when={bulk()}><BulkDialog kind="exit" accounts={all.chosen} state={all.state} onClose={() => setBulk(false)} /></Show>
    </div>
  );
}
