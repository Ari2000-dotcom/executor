import { useEffect, useState } from "react";
import { useApp } from "../store";
import { useAccounts, useBook } from "../hooks";
import { useAllBooks, useMulti } from "../multi";
import { useOrderActions } from "../components/OrderActions";
import PositionPanel from "../components/PositionPanel";
import AccountRail from "../components/AccountRail";
import ScopeSwitch from "../components/ScopeSwitch";
import BulkDialog from "../components/BulkDialog";
import { Empty } from "../components/ui";

const PAGE = "page mx-auto flex h-full max-w-[2000px] p-1.5";

export default function PositionsPage({ shown }: { shown: boolean }) {
  const accounts = useAccounts().data ?? [];
  return useMulti().all && accounts.length > 1 ? <Several shown={shown} /> : <One />;
}

function One() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line
  const positions = q.data?.positions ?? [];
  const acts = useOrderActions(positions);
  return (
    <div className={`${PAGE} flex-col`}>
      {q.isLoading ? <Empty>Loading...</Empty> :
        <PositionPanel id="positions" fill lead={<ScopeSwitch />} positions={positions} loggedIn={loggedIn} on={acts.positions} onExitAll={acts.askExitAll} />}
      {acts.dialogs}
    </div>
  );
}

function Several({ shown }: { shown: boolean }) {
  const accounts = useAccounts().data ?? [];
  const all = useAllBooks(accounts, shown);
  const acts = useOrderActions(all.positions);
  const [bulk, setBulk] = useState(false);
  return (
    <div className={`${PAGE} gap-1.5`}>
      <AccountRail accounts={accounts} chosen={all.chosen} state={all.state} every={all.every} show="positions" />
      <div className="flex min-w-0 flex-1 flex-col">
        <PositionPanel id="positions-all" fill lead={<ScopeSwitch />} multi={{ money: all.money, accounts: all.chosen.length }} positions={all.positions} loggedIn={all.chosen.length > 0}
          on={acts.positions} onExitAll={() => setBulk(true)} />
      </div>
      {acts.dialogs}
      {bulk && <BulkDialog kind="exit" accounts={all.chosen} state={all.state} onClose={() => setBulk(false)} />}
    </div>
  );
}
