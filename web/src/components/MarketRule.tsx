// For an account where market orders are not accepted: how its market orders are priced and chased.
import { createSignal, onMount, Show } from "solid-js";
import { api, asError, type ApiError, type MarketRule } from "../api";
import { useApp } from "../store";
import { ErrorBox, Modal, Seg } from "./ui";

export default function MarketRuleDialog(props: { id: string; label: string; all: string[]; onClose: () => void }) {
  const app = useApp();
  const [rule, setRule] = createSignal<MarketRule | null>(null);
  const [every, setEvery] = createSignal(false);
  const [error, setError] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const set = (p: Partial<MarketRule>) => setRule((r) => ({ ...r!, ...p }));
  onMount(async () => { try { setRule(await api.marketRule(props.id)); } catch (e) { setError(asError(e)); } });
  const save = async () => {
    const r = rule();
    if (!r || busy()) return;
    setBusy(true); setError(null);
    try {
      for (const id of every() ? props.all : [props.id]) await api.saveMarketRule(r, id);
      app.good("Saved", every() ? `Market order setting for ${props.all.length} accounts.` : `Market order setting for ${props.label}.`);
      props.onClose();
    } catch (e) { setError(asError(e)); } finally { setBusy(false); }
  };
  const Text = (p: { label: string; value: string; on: (v: string) => void; hint: string }) => (
    <label class="block text-[12px] text-muted">{p.label}
      <input class="input num !h-[28px] mt-0.5 w-full" value={p.value} onChange={(e) => p.on(e.currentTarget.value)} />
      <span class="mt-0.5 block text-[11px]">{p.hint}</span>
    </label>
  );
  return (
    <Modal title={`Market orders: ${props.label}`} onClose={props.onClose} width={480}>
      <Show when={rule()} fallback={<p class="text-muted">Loading...</p>}>
        <label class="flex items-center gap-2 text-[13px] font-semibold text-bright">
          <input type="checkbox" checked={rule()!.on} onChange={(e) => set({ on: e.currentTarget.checked })} />
          Send market orders as limit orders
        </label>
        <p class="mb-3 mt-1 text-[12px] text-muted">For accounts where market orders are not accepted. It covers every market order: entries, baskets and exits.</p>
        <fieldset class="space-y-3" disabled={!rule()!.on} classList={{ "opacity-45": !rule()!.on }}>
          <div class="grid grid-cols-2 gap-3">
            <div><span class="label">Price from</span>
              <Seg value={rule()!.bidask ? 0 : 1} onChange={(v) => set({ bidask: v === 0 })} items={[{ id: 0, label: "Bid / ask", hint: "The best price waiting on the other side; the last price when there is none" }, { id: 1, label: "Last price" }]} /></div>
            <Text label="Go past it by" value={rule()!.adjust} on={(adjust) => set({ adjust })} hint="Points or %, for example 1 or 0.5%" />
          </div>
          <div class="grid grid-cols-3 gap-3">
            <Text label="Times to re-price" value={String(rule()!.times)} on={(v) => set({ times: Math.max(0, Math.min(25, Math.round(+v) || 0)) })} hint="0 to leave it where it is" />
            <Text label="Seconds between" value={String(rule()!.every_seconds)} on={(v) => set({ every_seconds: Math.max(1, Math.min(60, Math.round(+v) || 1)) })} hint="1 to 60" />
            <Text label="Chase limit" value={rule()!.max_chase} on={(max_chase) => set({ max_chase })} hint="Stop this far from the first price. 0: no stop" />
          </div>
          <label class="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={rule()!.force_last} onChange={(e) => set({ force_last: e.currentTarget.checked })} />
            Push it through on the last try, with a price much further into the book
          </label>
        </fieldset>
        <Show when={props.all.length > 1}>
          <label class="mt-3 flex items-center gap-2 text-[12px] text-muted"><input type="checkbox" checked={every()} onChange={(e) => setEvery(e.currentTarget.checked)} />Use this for all {props.all.length} accounts</label>
        </Show>
      </Show>
      <div class="mt-2"><ErrorBox error={error()} /></div>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-ghost" onClick={props.onClose}>Cancel</button>
        <button type="button" class="btn-primary" disabled={!rule() || busy()} onClick={save}>{busy() ? "Saving..." : "Save"}</button>
      </div>
    </Modal>
  );
}
