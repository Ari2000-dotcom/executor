import { useState } from "react";
import { CircleAlert, Search } from "lucide-react";
import { sgn, type AccountRow } from "../api";
import { AUTO_LIMIT, setMulti, useMulti, type AccountState } from "../multi";
import { useTickVersion } from "../ticks";
import { livePnl } from "./PositionsTable";

const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "");
const total = (s?: AccountState) => (s?.positions ?? []).reduce((n, p) => n + livePnl(p), 0);

/** The list of accounts beside the all-accounts tables: tick to include, click a name to see only that one. */
export default function AccountRail({ accounts, chosen, state, every, show }: {
  accounts: AccountRow[]; chosen: AccountRow[]; state: Map<string, AccountState>; every: number; show: "positions" | "orders";
}) {
  useTickVersion();
  const { ids } = useMulti();
  const [q, setQ] = useState("");
  const on = new Set(chosen.map((a) => a.id));
  const words = q.trim().toLowerCase();
  const list = accounts.filter((a) => !words || `${a.label} ${a.client}`.toLowerCase().includes(words));
  const ready = accounts.filter((a) => a.loggedIn);
  const all = ready.length > 0 && ready.every((a) => on.has(a.id));
  const flip = (id: string) => setMulti({ ids: on.has(id) ? [...on].filter((x) => x !== id) : [...on, id] });
  const mtm = chosen.reduce((n, a) => n + total(state.get(a.id)), 0);

  return (
    <aside className="acct-rail panel" aria-label="Accounts shown">
      <label className="acct-head">
        <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = !all && on.size > 0; }}
          title={all ? "Untick every account" : "Tick every logged in account"} onChange={() => setMulti({ ids: all ? [] : ready.map((a) => a.id) })} />
        <span className="flex-1">{chosen.length} of {accounts.length} accounts</span>
      </label>
      <label className="acct-search">
        <Search size={13} aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find account" aria-label="Find account" />
      </label>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list.map((a) => {
          const s = state.get(a.id), v = total(s);
          return (
            <li key={a.id} className={`acct-row ${on.has(a.id) ? "on" : ""}`}>
              <input type="checkbox" aria-label={`Show ${a.label}`} checked={on.has(a.id)} disabled={!a.loggedIn} onChange={() => flip(a.id)} />
              <button type="button" disabled={!a.loggedIn} onClick={() => setMulti({ ids: [a.id] })} title={a.loggedIn ? `Show only ${a.label}` : `${a.label} is not logged in. Log it in from the Accounts page.`}>
                <span className="min-w-0 flex-1">
                  <span className="acct-name">{a.label}</span>
                  <span className="acct-sub">{a.client}</span>
                </span>
                <span className="text-right">
                  {!a.loggedIn ? <span className="acct-sub text-warn-ink">Logged out</span>
                    : !s ? <span className="acct-sub">Not shown</span>
                    : s.error ? <span className="acct-sub text-down" title={s.error}><CircleAlert size={12} aria-hidden className="mr-1 inline" />Not read</span>
                    : s.loading ? <span className="acct-sub">Loading</span>
                    : (
                      <>
                        <span className={`acct-name num ${tone(v)}`}>{sgn(v)}</span>
                        <span className="acct-sub">{show === "positions" ? `${s.open} open` : `${s.waiting} waiting`}{s.alerts > 0 && <b className="ml-1.5 text-warn-ink" title="Stop loss warnings">! {s.alerts}</b>}</span>
                      </>
                    )}
                </span>
              </button>
            </li>
          );
        })}
        {!list.length && <li className="p-3 text-[12px] text-muted">No account matches.</li>}
      </ul>
      <footer className="acct-foot">
        <div className="flex items-baseline justify-between"><span className="text-muted">Total MTM</span><b className={`num text-[14px] ${tone(mtm) || "text-bright"}`}>{sgn(mtm)}</b></div>
        <div className="text-[11px] text-muted">
          Each account is read every {Math.round(every / 1000)} s.
          {ids === null && ready.length > AUTO_LIMIT && ` The first ${AUTO_LIMIT} are ticked.`}
        </div>
      </footer>
    </aside>
  );
}
