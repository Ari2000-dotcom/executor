import { UserRound, Users } from "lucide-react";
import { useAccounts } from "../hooks";
import { setMulti, useMulti } from "../multi";

/** One account (the one chosen in the top bar) or several side by side. Only shown when there are several. */
export default function ScopeSwitch() {
  const { all } = useMulti();
  const several = (useAccounts().data?.length ?? 0) > 1;
  if (!several) return null;
  return (
    <div className="scope" role="group" aria-label="Which accounts">
      <button type="button" aria-pressed={!all} onClick={() => setMulti({ all: false })} title="Only the account chosen in the top bar"><UserRound size={13} aria-hidden />One account</button>
      <button type="button" aria-pressed={all} onClick={() => setMulti({ all: true })} title="Several accounts together"><Users size={13} aria-hidden />All accounts</button>
    </div>
  );
}
