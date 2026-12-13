import { createSignal, For, Show } from "solid-js";
import { api, asError, bookKey, expiryShort, inr, niceName, num, ocoLeft, PRODUCT, type ApiError, type Order, type Position } from "../api";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import { useLtp } from "../ticks";
import { loadSl, saveSl, slPlan } from "../slmath";
import { ErrorBox, Modal, NumBox, Seg } from "./ui";
import { Whose } from "./Dialogs";

type Tab = "sl" | "exit" | "partial";

/** Opened from a completed order. Works on the quantity that order filled, capped at what is still open. */
export default function FillDialog(props: { order: Order; positions: Position[]; onClose: () => void }) {
  const app = useApp();
  const order = props.order; // the order as it was when the dialog opened
  const token = order._token ?? order.symboltoken ?? "";
  const key = `${order.exchange}|${token}|${order.producttype}`;
  const pos = () => props.positions.find((p) => p.key === key);
  const tick = useLtp(() => order.exchange, () => token);
  const live = () => tick() ?? pos()?.ltp ?? 0;
  const lot = order._lot && order._lot > 0 ? order._lot : 1;
  const orderBuy = order.transactiontype === "BUY";
  const filled = num(order.filledshares) || num(order.quantity);
  const held = () => { const p = pos(); return p && p.open ? Math.abs(p.net) : 0; };
  // The stop loss and exit act on what is held. Opened from an order that reduced the position,
  // the direction and the average come from the position, never from that order.
  const wasBuy = () => (held() ? pos()!.net > 0 : orderBuy);
  const closing = () => held() > 0 && orderBuy !== wasBuy();
  const fillAvg = num(order.averageprice);
  const avg = () => (closing() ? pos()!.avg : fillAvg);
  const maxQty = () => (closing() ? held() : Math.min(filled, held()));
  const covered = () => pos()?.sl_qty ?? 0;

  const [tab, setTab] = createSignal<Tab>("sl");
  const prefs = loadSl();
  // stop loss
  const [mode, setMode] = createSignal<"pct" | "exact">("pct");
  const [pct, setPct] = createSignal(prefs.pct);
  const [gap, setGap] = createSignal(prefs.gap);
  const [trig, setTrig] = createSignal("");
  const [limit, setLimit] = createSignal("");
  const [qty, setQty] = createSignal(String(maxQty()));
  // partial exit
  const [pLots, setPLots] = createSignal(String(Math.max(1, Math.floor(maxQty() / lot / 2))));
  const [trim, setTrim] = createSignal(true);
  const [err, setErr] = createSignal<ApiError | string | null>(null);
  const [busy, setBusy] = createSignal(false);

  // trigger and limit: from the percentage and gap, or typed by hand
  const auto = () => slPlan({ entryIsBuy: wasBuy(), ref: avg(), mode: "pct", pct: pct(), price: "", gap: gap(), tick: 0.05 });
  const trigger = () => (mode() === "pct" ? auto().trigger : num(trig()));
  const lim = () => (mode() === "pct" ? auto().limit : num(limit()));
  const slError = () => {
    const t = trigger(), l = lim(), now = live(), buy = wasBuy();
    let e: string | null = null;
    if (mode() === "pct") e = auto().error;
    else if (!t) e = "Enter the trigger price.";
    else if (!l) e = "Enter the limit price.";
    else if ((buy && l > t) || (!buy && l < t)) e = `For a ${buy ? "sell" : "buy"} stop loss the limit must be ${buy ? "at or below" : "at or above"} the trigger.`;
    if (!e && now && ((buy && t >= now) || (!buy && t <= now)))
      e = `The trigger ${inr(t)} is already past the current price ${inr(now)}, so it would fire at once. Pick a trigger ${buy ? "below" : "above"} the current price.`;
    return e;
  };
  const slQty = () => num(qty());
  const qtyError = () => (!(slQty() >= 1) || slQty() > maxQty() ? `Choose between 1 and ${maxQty()} units.` : lot > 1 && slQty() % lot !== 0 ? `Quantity must be a whole number of lots (${lot} units each).` : null);

  const pQty = () => num(pLots()) * lot;
  const pError = () => (!(num(pLots()) >= 1) || !Number.isInteger(num(pLots())) ? "Enter a whole number of lots." : pQty() > maxQty() ? `You can close at most ${maxQty()} units (${Math.floor(maxQty() / lot)} lots) of this fill.` : null);

  // the server said a stop loss is already there: pressing again places it on purpose
  const anyway = () => { const e = err(); return typeof e === "object" && e?.code === "SL_EXISTS"; };
  const done = (title: string, msg: string) => { app.good(title, msg); qc.invalidateQueries({ queryKey: bookKey(order._acct?.id) }); app.refresh(); props.onClose(); };
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(asError(e)); } finally { setBusy(false); } };

  const placeSl = () => {
    const e = slError() ?? qtyError(), again = anyway(), t = trigger(), l = lim(), units = slQty(), m = mode();
    run(async () => {
      if (e) throw asError(e);
      if (m === "pct") saveSl({ pct: pct(), gap: gap() }); else saveSl({ gap: gap() || prefs.gap });
      const d = await api.stoploss({ key, trigger: t.toFixed(2), price: l.toFixed(2), qty: units, allow_extra: again }, order._acct?.id);
      if (d.error) app.fail({ ...d.error, title: `Only part of the stop loss went out. ${d.unsent} units are NOT protected`, message: `${d.error.title}. ${d.error.message}` });
      else done("Stop loss placed", `${niceName(order)}: ${units} units. Trigger ${inr(t)}, limit ${inr(l)}${d.orders.length > 1 ? `, sent as ${d.orders.length} orders` : ""}.`);
    });
  };
  const exit = (units: number, trimSl: boolean) => run(async () => {
    const part = units < held();
    const d = await api.exit(key, part ? units : undefined, trimSl, order._acct?.id);
    const r = d.results[0];
    if (!r) throw asError("That position is not open any more.");
    if (!r.ok) { if (r.error) throw r.error; throw asError("The exit was refused."); }
    done(part ? "Partial exit sent" : "Exit sent", `${niceName(order)}: ${units} units closed at market.${r.trimmed ? " The stop loss was reduced to match." : ""}`);
    if (r.oco_left) app.fail(ocoLeft(r.oco_left));
  });

  return (
    <Modal title={niceName(order)} onClose={props.onClose} width={540} tone={wasBuy() ? "buy" : "sell"}>
      {order._acct && <div class="mb-3"><Whose a={order._acct} /></div>}
      <div class="mb-4 text-[13px] text-ink2">
        {orderBuy ? "Bought" : "Sold"} {filled} units at {inr(fillAvg)}{expiryShort(order._expiry) ? `  ·  ${expiryShort(order._expiry)}` : ""}  ·  {PRODUCT[order.producttype] ?? order.producttype}
        <div class="mt-1 flex gap-4 text-xs text-muted">
          <span>Open now: <span class="num text-text">{held()}</span></span>
          <span>Stop loss covers: <span class={`num ${covered() === held() ? "text-up" : covered() > held() ? "text-down" : "text-warn-ink"}`}>{covered()}</span></span>
          <span>Price now: <span class="num text-text">{live() ? inr(live()) : "-"}</span></span>
        </div>
      </div>
      {closing() && <p class="mb-3 rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
        This order reduced your position. What you set here is for the {held()} units still {wasBuy() ? "bought" : "sold"}, average {inr(avg())}.
      </p>}
      {(pos()?.oco_qty ?? 0) > 0 && <p class="mb-3 rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
        An OCO order set in Angel One covers {pos()?.oco_qty} units. Executor cannot change or cancel it: after an exit, cancel or resize it there. A second stop loss can fill as well as the OCO.
      </p>}
      <Show when={maxQty() > 0} fallback={<p class="rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">This position is already closed, so there is nothing to protect or exit.</p>}>
        <Seg value={tab()} onChange={(t) => { setTab(t); setErr(null); }} items={[{ id: "sl", label: "Set stop loss" }, { id: "exit", label: "Exit" }, { id: "partial", label: "Partial exit" }]} />

        <Show when={tab() === "sl"}>
          <div class="mt-4 space-y-3">
            <Seg value={mode()} onChange={setMode} items={[{ id: "pct", label: "% from fill price" }, { id: "exact", label: "Exact prices" }]} />
            <Show when={mode() === "pct"} fallback={
              <div class="grid grid-cols-2 gap-3">
                <label><span class="label">Trigger price</span><NumBox value={trig()} onChange={setTrig} step={0.05} seed={live()} autoFocus /></label>
                <label><span class="label">Limit price</span><NumBox value={limit()} onChange={setLimit} step={0.05} seed={num(trig()) || live()} /></label>
              </div>
            }>
              <div class="grid grid-cols-2 gap-3">
                <label><span class="label">Distance from {inr(avg())}</span><NumBox value={pct()} onChange={setPct} step={1} unit="%" autoFocus /></label>
                <label><span class="label">Gap, trigger to limit</span><NumBox value={gap()} onChange={setGap} step={0.5} unit="Rs" placeholder="e.g. 5" /></label>
              </div>
            </Show>
            <div class="grid grid-cols-3 gap-3 rounded-md border border-line bg-field p-3 text-[13px]">
              <div><div class="sect">Trigger</div><div class="num text-[15px] font-medium text-bright">{trigger() ? inr(trigger()) : "-"}</div></div>
              <div><div class="sect">Limit</div><div class="num text-[15px] font-medium text-bright">{lim() ? inr(lim()) : "-"}</div></div>
              <label><div class="sect">Quantity (units)</div><input class="input num !h-[26px] text-right" value={qty()} inputmode="numeric" onInput={(e) => setQty(e.currentTarget.value)} /></label>
            </div>
            <p class="text-xs text-muted">A {wasBuy() ? "sell" : "buy"} stop loss limit order. Your percentage and gap are remembered, so the other leg of a straddle opens with the same numbers and you can change them there.</p>
            {(slError() && (mode() === "exact" || gap())) ? <p class="text-xs text-down">{slError()}</p> : qtyError() ? <p class="text-xs text-down">{qtyError()}</p> : null}
            <ErrorBox error={err()} />
            <div class="flex justify-end gap-2"><button class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
              <button class={wasBuy() ? "btn-sell" : "btn-buy"} disabled={busy() || !!slError() || !!qtyError()} onClick={placeSl}>{anyway() ? "Place anyway" : "Place stop loss"}</button></div>
          </div>
        </Show>

        <Show when={tab() === "exit"}>
          <div class="mt-4 space-y-3">
            <p class="text-[13px] text-text">Close {maxQty()} units at the market price ({wasBuy() ? "sell" : "buy"}).
              {maxQty() >= held() ? " Orders still waiting on this instrument, such as a stop loss, are cancelled first." : " The stop loss is reduced to match what is left."}</p>
            <p class="text-xs text-muted">This goes straight to the exchange.</p>
            <ErrorBox error={err()} />
            <div class="flex justify-end gap-2"><button class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
              <button class={wasBuy() ? "btn-sell" : "btn-buy"} disabled={busy()} onClick={() => exit(maxQty(), true)}>Exit {maxQty()} units</button></div>
          </div>
        </Show>

        <Show when={tab() === "partial"}>
          <div class="mt-4 space-y-3">
            <div class="flex flex-wrap items-end gap-3">
              <label class="w-[170px]"><span class="label">Lots to close</span><NumBox value={pLots()} onChange={setPLots} step={1} min={1} unit="lots" autoFocus /></label>
              <div class="flex gap-1.5 pb-0.5"><For each={[25, 50, 75]}>{(p) => (
                <button class="num h-[36px] rounded-md border border-line-strong bg-raised px-3 text-[12px] text-ink2 hover:bg-hover" onClick={() => setPLots(String(Math.max(1, Math.round((maxQty() / lot) * (p / 100)))))}>{p}%</button>)}</For></div>
              <div class="num pb-1.5 text-[13px] text-text">{pError() ? "" : `${pQty()} units, ${held() - pQty()} stay open`}</div>
            </div>
            <label class="flex cursor-pointer items-center gap-2 text-[13px] text-ink2">
              <input type="checkbox" checked={trim()} onChange={(e) => setTrim(e.currentTarget.checked)} />
              Reduce my stop loss to match what is left
            </label>
            {pError() && <p class="text-xs text-down">{pError()}</p>}
            <ErrorBox error={err()} />
            <div class="flex justify-end gap-2"><button class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
              <button class={wasBuy() ? "btn-sell" : "btn-buy"} disabled={busy() || !!pError()} onClick={() => exit(pQty(), trim())}>Exit {pError() ? "" : pQty() + " units"} at market</button></div>
          </div>
        </Show>
      </Show>
    </Modal>
  );
}
