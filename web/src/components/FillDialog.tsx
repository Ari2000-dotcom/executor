import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, bookKey, expiryShort, inr, niceName, num, ocoLeft, PRODUCT, type ApiError, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useLtp } from "../ticks";
import { loadSl, saveSl, slPlan } from "../slmath";
import { ErrorBox, Modal, NumBox, Seg } from "./ui";
import { Whose } from "./Dialogs";

type Tab = "sl" | "exit" | "partial";

/** Opened from a completed order. Works on the quantity that order filled, capped at what is still open. */
export default function FillDialog({ order, positions, onClose }: { order: Order; positions: Position[]; onClose: () => void }) {
  const { good, fail, refresh } = useApp();
  const qc = useQueryClient();
  const token = order._token ?? order.symboltoken ?? "";
  const key = `${order.exchange}|${token}|${order.producttype}`;
  const pos = positions.find((p) => p.key === key);
  const live = useLtp(order.exchange, token) ?? pos?.ltp ?? 0;
  const lot = order._lot && order._lot > 0 ? order._lot : 1;
  const orderBuy = order.transactiontype === "BUY";
  const filled = num(order.filledshares) || num(order.quantity);
  const held = pos && pos.open ? Math.abs(pos.net) : 0;
  // The stop loss and exit act on what is held. Opened from an order that reduced the position,
  // the direction and the average come from the position, never from that order.
  const wasBuy = held ? pos!.net > 0 : orderBuy;
  const closing = held > 0 && orderBuy !== wasBuy;
  const fillAvg = num(order.averageprice);
  const avg = closing ? pos!.avg : fillAvg;
  const maxQty = closing ? held : Math.min(filled, held);
  const covered = pos?.sl_qty ?? 0;

  const [tab, setTab] = useState<Tab>("sl");
  const prefs = useMemo(loadSl, []);
  // stop loss
  const [mode, setMode] = useState<"pct" | "exact">("pct");
  const [pct, setPct] = useState(prefs.pct);
  const [gap, setGap] = useState(prefs.gap);
  const [trig, setTrig] = useState("");
  const [limit, setLimit] = useState("");
  const [qty, setQty] = useState(String(maxQty));
  // partial exit
  const [pLots, setPLots] = useState(String(Math.max(1, Math.floor(maxQty / lot / 2))));
  const [trim, setTrim] = useState(true);
  const [err, setErr] = useState<ApiError | string | null>(null);
  const [busy, setBusy] = useState(false);

  // trigger and limit: from the percentage and gap, or typed by hand
  const auto = slPlan({ entryIsBuy: wasBuy, ref: avg, mode: "pct", pct, price: "", gap, tick: 0.05 });
  const trigger = mode === "pct" ? auto.trigger : num(trig);
  const lim = mode === "pct" ? auto.limit : num(limit);
  let slError: string | null = null;
  if (mode === "pct") slError = auto.error;
  else if (!trigger) slError = "Enter the trigger price.";
  else if (!lim) slError = "Enter the limit price.";
  else if ((wasBuy && lim > trigger) || (!wasBuy && lim < trigger)) slError = `For a ${wasBuy ? "sell" : "buy"} stop loss the limit must be ${wasBuy ? "at or below" : "at or above"} the trigger.`;
  if (!slError && live && ((wasBuy && trigger >= live) || (!wasBuy && trigger <= live)))
    slError = `The trigger ${inr(trigger)} is already past the current price ${inr(live)}, so it would fire at once. Pick a trigger ${wasBuy ? "below" : "above"} the current price.`;
  const slQty = num(qty);
  const qtyError = !(slQty >= 1) || slQty > maxQty ? `Choose between 1 and ${maxQty} units.` : lot > 1 && slQty % lot !== 0 ? `Quantity must be a whole number of lots (${lot} units each).` : null;

  const pQty = num(pLots) * lot;
  const pError = !(num(pLots) >= 1) || !Number.isInteger(num(pLots)) ? "Enter a whole number of lots." : pQty > maxQty ? `You can close at most ${maxQty} units (${Math.floor(maxQty / lot)} lots) of this fill.` : null;

  const done = (title: string, msg: string) => { good(title, msg); qc.invalidateQueries({ queryKey: bookKey(order._acct?.id) }); refresh(); onClose(); };
  const run = async (f: () => Promise<void>) => { setBusy(true); setErr(null); try { await f(); } catch (e) { setErr(asError(e)); } finally { setBusy(false); } };

  const placeSl = () => run(async () => {
    if (slError) throw asError(slError);
    if (qtyError) throw asError(qtyError);
    if (mode === "pct") saveSl({ pct, gap }); else saveSl({ gap: gap || prefs.gap });
    const d = await api.stoploss({ key, trigger: trigger.toFixed(2), price: lim.toFixed(2), qty: slQty, allow_extra: typeof err === "object" && err?.code === "SL_EXISTS" }, order._acct?.id);
    if (d.error) fail({ ...d.error, title: `Only part of the stop loss went out. ${d.unsent} units are NOT protected`, message: `${d.error.title}. ${d.error.message}` });
    else done("Stop loss placed", `${niceName(order)}: ${slQty} units. Trigger ${inr(trigger)}, limit ${inr(lim)}${d.orders.length > 1 ? `, sent as ${d.orders.length} orders` : ""}.`);
  });
  const exit = (units: number, trimSl: boolean) => run(async () => {
    const d = await api.exit(key, units < held ? units : undefined, trimSl, order._acct?.id);
    const r = d.results[0];
    if (!r) throw asError("That position is not open any more.");
    if (!r.ok) { if (r.error) throw r.error; throw asError("The exit was refused."); }
    done(units < held ? "Partial exit sent" : "Exit sent", `${niceName(order)}: ${units} units closed at market.${r.trimmed ? " The stop loss was reduced to match." : ""}`);
    if (r.oco_left) fail(ocoLeft(r.oco_left));
  });

  const closed = maxQty <= 0;
  // the server said a stop loss is already there: pressing again places it on purpose
  const anyway = typeof err === "object" && err?.code === "SL_EXISTS";
  return (
    <Modal title={niceName(order)} onClose={onClose} width={540} tone={wasBuy ? "buy" : "sell"}>
      {order._acct && <div className="mb-3"><Whose a={order._acct} /></div>}
      <div className="mb-4 text-[13px] text-ink2">
        {orderBuy ? "Bought" : "Sold"} {filled} units at {inr(fillAvg)}{expiryShort(order._expiry) ? `  ·  ${expiryShort(order._expiry)}` : ""}  ·  {PRODUCT[order.producttype] ?? order.producttype}
        <div className="mt-1 flex gap-4 text-xs text-muted">
          <span>Open now: <span className="num text-text">{held}</span></span>
          <span>Stop loss covers: <span className={`num ${covered === held ? "text-up" : covered > held ? "text-down" : "text-warn-ink"}`}>{covered}</span></span>
          <span>Price now: <span className="num text-text">{live ? inr(live) : "-"}</span></span>
        </div>
      </div>
      {closing && <p className="mb-3 rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
        This order reduced your position. What you set here is for the {held} units still {wasBuy ? "bought" : "sold"}, average {inr(avg)}.
      </p>}
      {(pos?.oco_qty ?? 0) > 0 && <p className="mb-3 rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
        An OCO order set in Angel One covers {pos?.oco_qty} units. Executor cannot change or cancel it: after an exit, cancel or resize it there. A second stop loss can fill as well as the OCO.
      </p>}
      {closed ? <p className="rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">This position is already closed, so there is nothing to protect or exit.</p> : (
        <>
          <Seg value={tab} onChange={(t) => { setTab(t); setErr(null); }} items={[{ id: "sl", label: "Set stop loss" }, { id: "exit", label: "Exit" }, { id: "partial", label: "Partial exit" }]} />

          {tab === "sl" && (
            <div className="mt-4 space-y-3">
              <Seg value={mode} onChange={setMode} items={[{ id: "pct", label: "% from fill price" }, { id: "exact", label: "Exact prices" }]} />
              {mode === "pct" ? (
                <div className="grid grid-cols-2 gap-3">
                  <label><span className="label">Distance from {inr(avg)}</span><NumBox value={pct} onChange={setPct} step={1} unit="%" autoFocus /></label>
                  <label><span className="label">Gap, trigger to limit</span><NumBox value={gap} onChange={setGap} step={0.5} unit="Rs" placeholder="e.g. 5" /></label>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <label><span className="label">Trigger price</span><NumBox value={trig} onChange={setTrig} step={0.05} seed={live} autoFocus /></label>
                  <label><span className="label">Limit price</span><NumBox value={limit} onChange={setLimit} step={0.05} seed={num(trig) || live} /></label>
                </div>
              )}
              <div className="grid grid-cols-3 gap-3 rounded-md border border-line bg-field p-3 text-[13px]">
                <div><div className="sect">Trigger</div><div className="num text-[15px] font-medium text-bright">{trigger ? inr(trigger) : "-"}</div></div>
                <div><div className="sect">Limit</div><div className="num text-[15px] font-medium text-bright">{lim ? inr(lim) : "-"}</div></div>
                <label><div className="sect">Quantity (units)</div><input className="input num !h-[26px] text-right" value={qty} inputMode="numeric" onChange={(e) => setQty(e.target.value)} /></label>
              </div>
              <p className="text-xs text-muted">A {wasBuy ? "sell" : "buy"} stop loss limit order. Your percentage and gap are remembered, so the other leg of a straddle opens with the same numbers and you can change them there.</p>
              {(slError && (mode === "exact" || gap)) ? <p className="text-xs text-down">{slError}</p> : qtyError ? <p className="text-xs text-down">{qtyError}</p> : null}
              <ErrorBox error={err} />
              <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button>
                <button className={wasBuy ? "btn-sell" : "btn-buy"} disabled={busy || !!slError || !!qtyError} onClick={placeSl}>{anyway ? "Place anyway" : "Place stop loss"}</button></div>
            </div>
          )}

          {tab === "exit" && (
            <div className="mt-4 space-y-3">
              <p className="text-[13px] text-text">Close {maxQty} units at the market price ({wasBuy ? "sell" : "buy"}).
                {maxQty >= held ? " Orders still waiting on this instrument, such as a stop loss, are cancelled first." : " The stop loss is reduced to match what is left."}</p>
              <p className="text-xs text-muted">This goes straight to the exchange.</p>
              <ErrorBox error={err} />
              <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button>
                <button className={wasBuy ? "btn-sell" : "btn-buy"} disabled={busy} onClick={() => exit(maxQty, true)}>Exit {maxQty} units</button></div>
            </div>
          )}

          {tab === "partial" && (
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="w-[170px]"><span className="label">Lots to close</span><NumBox value={pLots} onChange={setPLots} step={1} min={1} unit="lots" autoFocus /></label>
                <div className="flex gap-1.5 pb-0.5">{[25, 50, 75].map((p) => (
                  <button key={p} className="num h-[36px] rounded-md border border-line-strong bg-raised px-3 text-[12px] text-ink2 hover:bg-hover" onClick={() => setPLots(String(Math.max(1, Math.round((maxQty / lot) * (p / 100)))))}>{p}%</button>))}</div>
                <div className="num pb-1.5 text-[13px] text-text">{pError ? "" : `${pQty} units, ${held - pQty} stay open`}</div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink2">
                <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} />
                Reduce my stop loss to match what is left
              </label>
              {pError && <p className="text-xs text-down">{pError}</p>}
              <ErrorBox error={err} />
              <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={onClose}>Cancel</button>
                <button className={wasBuy ? "btn-sell" : "btn-buy"} disabled={busy || !!pError} onClick={() => exit(pQty, trim)}>Exit {pError ? "" : pQty + " units"} at market</button></div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
