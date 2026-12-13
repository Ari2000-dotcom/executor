import { Show } from "solid-js";
import UserRound from "lucide-solid/icons/user-round";
import Users from "lucide-solid/icons/users";
import { useAccounts } from "../hooks";
import { setMulti, useMulti } from "../multi";

/** One account (the one chosen in the top bar) or several side by side. Only shown when there are several. */
export default function ScopeSwitch() {
  const multi = useMulti();
  const accounts = useAccounts();
  return (
    <Show when={(accounts.data?.length ?? 0) > 1}>
      <div class="scope" role="group" aria-label="Which accounts">
        <button type="button" aria-pressed={!multi().all} onClick={() => setMulti({ all: false })} title="Only the account chosen in the top bar"><UserRound size={13} />One account</button>
        <button type="button" aria-pressed={multi().all} onClick={() => setMulti({ all: true })} title="Several accounts together"><Users size={13} />All accounts</button>
      </div>
    </Show>
  );
}
