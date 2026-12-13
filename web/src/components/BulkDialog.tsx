import { createMemo, createSignal, For, Show } from "solid-js";
import { api, asError, type AccountRow } from "../api";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import type { AccountState } from "../multi";
import { focusMe } from "../ext";
import { Modal } from "./ui";

export type Bulk = "exit" | "cancel";
type Result = { busy: boolean; bad: boolean; text: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Exit all or cancel all across the ticked accounts. It names every account before anything is sent, and
 *  then keeps each account's answer on screen next to what is still open there. */
export default function BulkDialog(props: { kind: Bulk; accounts: AccountRow[]; state: Map<string, AccountState>; onClose: () => void }) {
  const app = useApp();
  const exit = props.kind === "exit";
  const word = exit ? "open position" : "waiting order";
  // fixed when the button is pressed, so the list cannot change under the answers
  const [sent, setSent] = createSignal<string[] | null>(null);
  const [results, setResults] = createSignal<Record<string, Result>>({});
  // the counts shown must be fresh ones
  qc.invalidateQueries({ queryKey: ["abook"] });

  const count = (a: AccountRow) => (exit ? props.state.get(a.id)?.open : props.state.get(a.id)?.cancellable) ?? 0;
  // an account that could not be read may still hold something, so it is asked as well
  const unread = (a: AccountRow) => { const s = props.state.get(a.id); return !s || s.loading || !!s.error; };
  const targets = createMemo(() => props.accounts.filter((a) => unread(a) || count(a) > 0));
  const total = () => targets().reduce((n, a) => n + count(a), 0);
  const appOnly = () => props.accounts.reduce((n, a) => n + (props.state.get(a.id)?.appOnly ?? 0), 0);
  const busy = () => Object.values(results()).some((r) => r.busy);

  const one = async (a: AccountRow): Promise<Result> => {
    try {
      if (exit) {
        const d = await api.exit("", undefined, true, a.id);
        const bad = d.results.filter((r) => !r.ok);
        const left = d.results.reduce((n, r) => n + (r.oco_left ?? 0), 0);
        const oco = left ? ` Check the OCO order for ${left} units in Angel One.` : "";
        if (bad.length) return { busy: false, bad: true, text: `${bad.length} of ${d.results.length} NOT closed: ${bad[0].symbol}. ${bad[0].error?.title ?? "Refused"}. Its stop loss may already be cancelled.${oco}` };
        return { busy: false, bad: !!left, text: (d.results.length ? `${plural(d.results.length, "exit")} sent.` : "Nothing was open.") + oco };
      }
      const d = await api.cancelAll(a.id);
      const bad = d.results.filter((r) => !r.ok);
      const kept = d.app_only ? ` ${plural(d.app_only, "OCO order")} NOT cancelled: do it in Angel One.` : "";
      if (bad.length) return { busy: false, bad: true, text: `${bad.length} of ${d.results.length} NOT cancelled. ${bad[0].error?.title ?? "Refused"}.${kept}` };
      return { busy: false, bad: !!d.app_only, text: (d.results.length ? `${plural(d.results.length, "cancel")} sent.` : "Nothing was waiting.") + kept };
    } catch (e) {
      const x = asError(e);
      return { busy: false, bad: true, text: `${x.title}. ${x.message}` };
    }
  };

  const go = () => {
    const to = targets();
    setSent(to.map((a) => a.id));
    setResults(Object.fromEntries(to.map((a) => [a.id, { busy: true, bad: false, text: "Sending..." }])));
    // all accounts at once: each has its own login and its own order limit, so none waits for another
    Promise.all(to.map(async (a) => {
      const r = await one(a);
      app.notify({ level: r.bad ? "error" : "ok", cat: "order", title: r.text, account: a.label });
      setResults((x) => ({ ...x, [a.id]: r }));
      qc.invalidateQueries({ queryKey: ["abook", a.id] });
    })).then(app.refresh);
  };

  const list = () => (sent() ? props.accounts.filter((a) => sent()!.includes(a.id)) : props.accounts);
  const failed = () => Object.values(results()).filter((r) => r.bad).length;

  return (
    <Modal title={exit ? "Exit all positions in the ticked accounts" : "Cancel all open orders in the ticked accounts"} onClose={() => { if (!busy()) props.onClose(); }} width={600}>
      <p class="text-[13px] text-text">
        {exit ? "Every open position in these accounts is closed with a market order. Orders still waiting on those instruments, such as stop losses, are cancelled first."
          : "Every order that is still open or waiting for its trigger is cancelled, stop losses included. Positions that lose their stop loss stay open."}
        {" "}Filters on the table are not applied.
      </p>
      <Show when={!sent() && appOnly() > 0}><p class="mt-2 rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">{plural(appOnly(), "OCO order")} set in Angel One will NOT be cancelled. Check them there.</p></Show>
      <ul class="bulk-list" aria-live="polite">
        <For each={list()}>
          {(a) => {
            const r = () => results()[a.id];
            return (
              <li class={!sent() && !targets().includes(a) ? "idle" : ""}>
                <span class="who"><b>{a.label}</b><span class="num">{a.client}</span></span>
                <Show when={r()} fallback={
                  <span class="what">
                    {unread(a) ? <span class="text-warn-ink">{props.state.get(a.id)?.error ? `Could not be read (${props.state.get(a.id)!.error}). It will still be asked.` : "Not read yet. It will still be asked."}</span>
                      : count(a) ? <span>{plural(count(a), word)}</span> : <span class="text-muted">Nothing {exit ? "open" : "waiting"}: not touched</span>}
                  </span>
                }>
                  <span class="what">
                    <span class={r().bad ? "text-down" : r().busy ? "text-muted" : "text-up"}>{r().text}</span>
                    <Show when={!r().busy}><span class="text-muted">{unread(a) ? "Could not be read since: check it." : `Now ${plural(count(a), word)}.`}</span></Show>
                  </span>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={!sent()}><p class="text-[12px] text-muted">This goes straight to the exchange.</p></Show>
      <Show when={sent() && !busy()}><p class={`text-[13px] font-medium ${failed() ? "text-down" : "text-up"}`}>{failed() ? `${plural(failed(), "account")} need${failed() === 1 ? "s" : ""} your attention.` : "Every account accepted. Check that the counts reach zero."}</p></Show>
      <div class="mt-3 flex justify-end gap-2">
        <Show when={!sent()} fallback={<button type="button" class="btn-primary" disabled={busy()} onClick={() => props.onClose()}>{busy() ? "Sending..." : "Close"}</button>}>
          <button type="button" class="btn-ghost" onClick={() => props.onClose()} ref={focusMe}>Back</button>
          <button type="button" class="btn-sell" disabled={!targets().length} onClick={go}>
            {!targets().length ? `Nothing ${exit ? "to exit" : "to cancel"}`
              : `${exit ? "Exit" : "Cancel"} ${total() ? plural(total(), exit ? "position" : "order") : "all"} in ${plural(targets().length, "account")}`}
          </button>
        </Show>
      </div>
    </Modal>
  );
}
