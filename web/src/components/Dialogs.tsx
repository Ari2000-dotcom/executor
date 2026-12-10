import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Hash, KeyRound, Lock, ShieldCheck } from "lucide-react";
import Entry from "./Field";
import { api, asError, bookKey, inr, niceName, num, type Acct, type ApiError, type Book, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useLtp } from "../ticks";
import { loadGap, saveGap, slPlan } from "../slmath";
import { ErrorBox, Modal, NumBox, Seg, type Tone } from "./ui";

function Row({ children }: { children: ReactNode }) {
  return <div className="flex gap-2.5">{children}</div>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 flex-1"><span className="label">{label}</span>{children}</label>;
}

/** Which account a dialog will act on, in the all-accounts view. */
export function Whose({ a }: { a?: Acct }) {
  return a ? <p className="acct-line">Account <b>{a.label}</b><span className="num">{a.client}</span></p> : null;
}

export function LoginDialog({ onClose }: { onClose: () => void }) {
  const { session, log, refresh } = useApp();
  const saved = session?.saved;
  const [key, setKey] = useState(saved?.apiKey ?? "");
  const [client, setClient] = useState(saved?.client ?? "");
  const [pin, setPin] = useState("");
  const [totp, setTotp] = useState("");
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await api.login({ api_key: key, client, pin, totp });
      refresh(); onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="Log in to Angel One" onClose={onClose} width={460}>
      <form className="space-y-3.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Entry label="API key" icon={KeyRound} mono value={key} onChange={(e) => setKey(e.target.value)} placeholder="From SmartAPI, My Apps" autoFocus={!key} />
        <div className="grid grid-cols-2 gap-3">
          <Entry label="Client code" icon={Hash} mono value={client} onChange={(e) => setClient(e.target.value)} placeholder="A123456" />
          <Entry label="PIN" icon={Lock} mono secret value={pin} onChange={(e) => setPin(e.target.value)} placeholder={saved?.pin ? "Saved in .env" : "4 digits"} />
        </div>
        <Entry label="TOTP code" icon={ShieldCheck} mono optional={saved?.totpAuto} value={totp} inputMode="numeric" autoFocus={!!key} placeholder="6 digits"
          hint={saved?.totpAuto ? "The saved secret is used if you leave this empty." : "From your authenticator app."} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary min-w-[96px]" disabled={busy}>{busy ? "Logging in..." : "Log in"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog({ title, body, action, onYes, onClose, tone }: { title: string; body: ReactNode; action: string; onYes: () => void; onClose: () => void; tone?: Tone }) {
  return (
    <Modal title={title} onClose={onClose} tone={tone}>
      <div className="whitespace-pre-line text-[13px] text-text">{body}</div>
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-ghost" onClick={onClose}>Back</button>
        <button className={tone === "buy" ? "btn-buy" : tone === "sell" ? "btn-sell" : "btn-primary"} onClick={() => { onClose(); onYes(); }} autoFocus>{action}</button>
      </div>
    </Modal>
  );
}

export function ModifyDialog({ order, onClose }: { order: Order; onClose: () => void }) {
  const { good } = useApp();
  const qc = useQueryClient();
  const lim = order.ordertype === "LIMIT" || order.ordertype === "STOPLOSS_LIMIT";
  const sl = order.ordertype.startsWith("STOPLOSS");
  const [qty, setQty] = useState(String(num(order.quantity)));
  const [price, setPrice] = useState(String(num(order.price)));
  const [trig, setTrig] = useState(String(num(order.triggerprice)));
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await api.modify({
        orderid: String(order.orderid), variety: order.variety, exchange: order.exchange, tradingsymbol: order.tradingsymbol, symboltoken: order._token ?? order.symboltoken ?? "",
        ordertype: order.ordertype, producttype: order.producttype, duration: order.duration || "DAY", transactiontype: order.transactiontype,
        quantity: qty, price: lim ? price : "0", triggerprice: sl ? trig : "0",
      }, order._acct?.id);
      // the row shows the new values at once; the exchange's confirmation arrives on the live order feed
      qc.setQueryData<Book>(bookKey(order._acct?.id), (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === order.orderid ? { ...x, quantity: qty, price: lim ? price : x.price, triggerprice: sl ? trig : x.triggerprice } : x)) });
      good("Order modified", `${order.tradingsymbol} updated. The exchange will confirm it in the Orders page.`);
      setTimeout(() => qc.invalidateQueries({ queryKey: bookKey(order._acct?.id) }), 1500);
      onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Modify ${order.transactiontype === "BUY" ? "buy" : "sell"} order · ${niceName(order)}`} onClose={onClose} width={560} tone={order.transactiontype === "BUY" ? "buy" : "sell"}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Whose a={order._acct} />
        <Row>
          <Field label="Quantity (units)"><NumBox value={qty} onChange={setQty} step={order._lot || 1} min={order._lot || 1} autoFocus={!sl} /></Field>
          {lim && <Field label={sl ? "Limit price" : "Price"}><NumBox value={price} onChange={setPrice} step={0.05} /></Field>}
          {sl && <Field label="Trigger price"><NumBox value={trig} onChange={setTrig} step={0.05} autoFocus /></Field>}
        </Row>
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className={order.transactiontype === "BUY" ? "btn-buy" : "btn-sell"} disabled={busy}>Modify order</button>
        </div>
      </form>
    </Modal>
  );
}

export function StopLossDialog({ pos, onClose }: { pos: Position; onClose: () => void }) {
  const { good, fail, log, refresh } = useApp();
  const qc = useQueryClient();
  const live = useLtp(pos.exchange, pos.token) ?? pos.ltp;
  const long = pos.net > 0;
  const [mode, setMode] = useState<"pct" | "price">("pct");
  const [pct, setPct] = useState("20");
  const [price, setPrice] = useState("");
  const [gap, setGap] = useState(loadGap());
  const [err, setErr] = useState<ApiError | string | null>(null);
  const [busy, setBusy] = useState(false);
  const side = long ? "sell" : "buy";
  // the server said a stop loss is already there: pressing again places it on purpose
  const anyway = typeof err === "object" && err?.code === "SL_EXISTS";
  // a long position was bought, so the stop loss sits below its average price; a short sits above
  const plan = slPlan({ entryIsBuy: long, ref: pos.avg || live, mode, pct, price, gap, tick: 0.05 });
  const go = async () => {
    if (plan.error) return setErr(plan.error);
    setBusy(true); setErr(null);
    try {
      saveGap(gap);
      const d = await api.stoploss({ key: pos.key, trigger: plan.trigger.toFixed(2), price: plan.limit.toFixed(2), allow_extra: anyway }, pos._acct?.id);
      log("ok", `Stop loss placed on ${pos.symbol}.`);
      const n = d.orders.length;
      if (d.error) fail({ ...d.error, title: `Only ${n} stop loss order${n > 1 ? "s" : ""} went out. ${d.unsent} units are NOT protected`, message: `${d.error.title}. ${d.error.message}` });
      else good("Stop loss placed", `${pos.symbol}: ${side} ${Math.abs(pos.net)} units. Trigger ${inr(plan.trigger)}, limit ${inr(plan.limit)}${n > 1 ? `, sent as ${n} orders` : ""}.`);
      qc.invalidateQueries({ queryKey: bookKey(pos._acct?.id) }); refresh(); onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Stop loss for ${niceName(pos)}`} onClose={onClose} width={480} tone={long ? "sell" : "buy"}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Whose a={pos._acct} />
        <p className="text-[13px] text-ink2">
          Holding <b className="num text-bright">{pos.net}</b> at <b className="num text-bright">{inr(pos.avg)}</b>. This places a {side} stop loss for {Math.abs(pos.net)}.
        </p>
        {(pos.oco_qty ?? 0) > 0 && <p className="rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
          An OCO order set in Angel One already covers {pos.oco_qty} units. If you add this stop loss as well, both can fill and leave you with a new position.
        </p>}
        <div className="grid grid-cols-2 gap-3">
          <div><span className="label">Set the trigger by</span>
            <Seg value={mode} onChange={setMode} items={[{ id: "pct", label: "% from average" }, { id: "price", label: "Price" }]} /></div>
          {mode === "pct"
            ? <Field label="Distance"><NumBox value={pct} onChange={setPct} step={1} unit="%" autoFocus /></Field>
            : <Field label="Trigger price"><NumBox value={price} onChange={setPrice} step={0.05} seed={live} autoFocus /></Field>}
        </div>
        <Field label="Gap between trigger and limit"><NumBox value={gap} onChange={setGap} step={0.5} unit="Rs" placeholder="e.g. 5" /></Field>
        <div className="grid grid-cols-3 gap-2 rounded-md border border-line bg-field p-3 text-[13px]">
          <div><div className="sect">Trigger</div><div className="num text-[15px] font-medium text-bright">{plan.trigger ? inr(plan.trigger) : "-"}</div></div>
          <div><div className="sect">Limit</div><div className="num text-[15px] font-medium text-bright">{plan.limit ? inr(plan.limit) : "-"}</div></div>
          <div><div className="sect">Price now</div><div className="num text-[15px] font-medium text-bright">{live ? inr(live) : "-"}</div></div>
        </div>
        <ErrorBox error={err ?? (plan.error && (gap || price) ? plan.error : null)} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className={long ? "btn-sell" : "btn-buy"} disabled={busy || !!plan.error}>{anyway ? "Place anyway" : "Place stop loss"}</button>
        </div>
      </form>
    </Modal>
  );
}
