import { createMemo, createSignal, Show } from "solid-js";
import CircleAlert from "lucide-solid/icons/circle-alert";
import Search from "lucide-solid/icons/search";
import { sgn, type AccountRow } from "../api";
import { AUTO_LIMIT, setMulti, useMulti, type AccountState } from "../multi";
import { useTickVersion } from "../ticks";
import { Keyed } from "../ext";
import { livePnl } from "./PositionsTable";

const tone = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "");
const total = (s?: AccountState) => (s?.positions ?? []).reduce((n, p) => n + livePnl(p), 0);

/** The list of accounts beside the all-accounts tables: tick to include, click a name to see only that one. */
export default function AccountRail(props: { accounts: AccountRow[]; chosen: AccountRow[]; state: Map<string, AccountState>; every: number; show: "positions" | "orders" }) {
  const ticks = useTickVersion();
  const multi = useMulti();
  const [q, setQ] = createSignal("");
  const on = createMemo(() => new Set(props.chosen.map((a) => a.id)));
  const list = createMemo(() => { const words = q().trim().toLowerCase(); return props.accounts.filter((a) => !words || `${a.label} ${a.client}`.toLowerCase().includes(words)); });
  const ready = createMemo(() => props.accounts.filter((a) => a.loggedIn));
  const all = () => ready().length > 0 && ready().every((a) => on().has(a.id));
  const flip = (id: string) => setMulti({ ids: on().has(id) ? [...on()].filter((x) => x !== id) : [...on(), id] });
  const mtm = createMemo(() => { ticks(); return props.chosen.reduce((n, a) => n + total(props.state.get(a.id)), 0); });

  return (
    <aside class="acct-rail panel" aria-label="Accounts shown">
      <label class="acct-head">
        <input type="checkbox" checked={all()} prop:indeterminate={!all() && on().size > 0}
          title={all() ? "Untick every account" : "Tick every logged in account"} onChange={() => setMulti({ ids: all() ? [] : ready().map((a) => a.id) })} />
        <span class="flex-1">{props.chosen.length} of {props.accounts.length} accounts</span>
      </label>
      <label class="acct-search">
        <Search size={13} />
        <input value={q()} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Find account" aria-label="Find account" />
      </label>
      <ul class="min-h-0 flex-1 overflow-y-auto">
        <Keyed each={list()} by={(a) => a.id}>
          {(a, id) => {
            const s = () => props.state.get(id);
            const v = createMemo(() => { ticks(); return total(s()); });
            return (
              <li class={`acct-row ${on().has(id) ? "on" : ""}`}>
                <input type="checkbox" aria-label={`Show ${a().label}`} checked={on().has(id)} disabled={!a().loggedIn} onChange={() => flip(id)} />
                <button type="button" disabled={!a().loggedIn} onClick={() => setMulti({ ids: [id] })} title={a().loggedIn ? `Show only ${a().label}` : `${a().label} is not logged in. Log it in from the Accounts page.`}>
                  <span class="min-w-0 flex-1">
                    <span class="acct-name">{a().label}</span>
                    <span class="acct-sub">{a().client}</span>
                  </span>
                  <span class="text-right">
                    {!a().loggedIn ? <span class="acct-sub text-warn-ink">Logged out</span>
                      : !s() ? <span class="acct-sub">Not shown</span>
                      : s()!.error ? <span class="acct-sub text-down" title={s()!.error}><CircleAlert size={12} class="mr-1 inline" />Not read</span>
                      : s()!.loading ? <span class="acct-sub">Loading</span>
                      : (
                        <>
                          <span class={`acct-name num ${tone(v())}`}>{sgn(v())}</span>
                          <span class="acct-sub">{props.show === "positions" ? `${s()!.open} open` : `${s()!.waiting} waiting`}{s()!.alerts > 0 && <b class="ml-1.5 text-warn-ink" title="Stop loss warnings">! {s()!.alerts}</b>}</span>
                        </>
                      )}
                  </span>
                </button>
              </li>
            );
          }}
        </Keyed>
        <Show when={!list().length}><li class="p-3 text-[12px] text-muted">No account matches.</li></Show>
      </ul>
      <footer class="acct-foot" title={`Each account is read every ${Math.round(props.every / 1000)} s`}>
        <div class="flex items-baseline justify-between"><span class="text-muted">Total MTM</span><b class={`num text-[14px] ${tone(mtm()) || "text-bright"}`}>{sgn(mtm())}</b></div>
        <Show when={multi().ids === null && ready().length > AUTO_LIMIT}><div class="text-[11px] text-muted">The first {AUTO_LIMIT} are ticked.</div></Show>
      </footer>
    </aside>
  );
}
