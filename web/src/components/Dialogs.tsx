import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, inr, num, type ApiError, type Book, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useLtp } from "../ticks";
import { loadGap, saveGap, slPlan } from "../slmath";
import { ErrorBox, Modal, Seg } from "./ui";

function Row({ children }: { children: ReactNode }) {
  return <div className="flex gap-2.5">{children}</div>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 flex-1"><span className="label">{label}</span>{children}</label>;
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
    <Modal title="Log in to Angel One" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Field label="API key"><input className="input" value={key} onChange={(e) => setKey(e.target.value)} placeholder="from the SmartAPI portal, My Apps" autoFocus={!key} /></Field>
        <Row>
          <Field label="Client code"><input className="input" value={client} onChange={(e) => setClient(e.target.value)} placeholder="for example A123456" /></Field>
          <Field label="PIN"><input className="input" type="password" value={pin} onChange={(e) => setPin(e.target.value)} placeholder={saved?.pin ? "saved in .env" : "4 digits"} /></Field>
        </Row>
        <Field label={saved?.totpAuto ? "TOTP code (optional, the saved secret is used if empty)" : "TOTP code from your authenticator app"}>
          <input className="input num" value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="6 digits" inputMode="numeric" autoFocus={!!key} />
        </Field>
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Logging in..." : "Log in"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog({ title, body, action, onYes, onClose }: { title: string; body: ReactNode; action: string; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="whitespace-pre-line text-[13px] text-text">{body}</div>
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-ghost" onClick={onClose}>Back</button>
        <button className="btn-primary" onClick={() => { onClose(); onYes(); }} autoFocus>{action}</button>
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
      });
      // the row shows the new values at once; the exchange's confirmation arrives on the live order feed
      qc.setQueryData<Book>(["book"], (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === order.orderid ? { ...x, quantity: qty, price: lim ? price : x.price, triggerprice: sl ? trig : x.triggerprice } : x)) });
      good("Order modified", `${order.tradingsymbol} updated. The exchange will confirm it in the Orders page.`);
      setTimeout(() => qc.invalidateQueries({ queryKey: ["book"] }), 1500);
      onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Modify ${order.transactiontype.toLowerCase()} ${order.tradingsymbol}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Row>
          <Field label="Quantity (units)"><input className="input num" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus={!sl} /></Field>
          {lim && <Field label={sl ? "Limit price" : "Price"}><input className="input num" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>}
          {sl && <Field label="Trigger price"><input className="input num" value={trig} onChange={(e) => setTrig(e.target.value)} autoFocus /></Field>}
        </Row>
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>Modify order</button>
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
  const side = long ? "SELL" : "BUY";
  // the server said a stop loss is already there: pressing again places it on purpose
  const anyway = typeof err === "object" && err?.code === "SL_EXISTS";
  // a long position was bought, so the stop loss sits below its average price; a short sits above
  const plan = slPlan({ entryIsBuy: long, ref: pos.avg || live, mode, pct, price, gap, tick: 0.05 });
  const go = async () => {
    if (plan.error) return setErr(plan.error);
    setBusy(true); setErr(null);
    try {
      saveGap(gap);
      const d = await api.stoploss({ key: pos.key, trigger: plan.trigger.toFixed(2), price: plan.limit.toFixed(2), allow_extra: anyway });
      log("ok", `Stop loss placed on ${pos.symbol}.`);
      const n = d.orders.length;
      if (d.error) fail({ ...d.error, title: `Only ${n} stop loss order${n > 1 ? "s" : ""} went out. ${d.unsent} units are NOT protected`, message: `${d.error.title}. ${d.error.message}` });
      else good("Stop loss placed", `${pos.symbol}: ${side} ${Math.abs(pos.net)} units. Trigger ${inr(plan.trigger)}, limit ${inr(plan.limit)}${n > 1 ? `, sent as ${n} orders` : ""}.`);
      qc.invalidateQueries({ queryKey: ["book"] }); refresh(); onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Stop loss for ${pos.symbol}`} onClose={onClose} width={480}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <p className="text-[13px] text-ink2">
          You hold {pos.net} units at an average of {inr(pos.avg)}. A {side} stop loss limit order for {Math.abs(pos.net)} units will wait at the exchange.
          When the price touches the trigger, it becomes a limit order at the limit price. Anything bigger than the exchange limit per order is split automatically.
        </p>
        {(pos.oco_qty ?? 0) > 0 && <p className="rounded-[8px] bg-warn px-3 py-2 text-[13px] text-warn-ink">
          An OCO order set in Angel One already covers {pos.oco_qty} units. If you add this stop loss as well, both can fill and leave you with a new position.
        </p>}
        <div className="grid grid-cols-2 gap-3">
          <div><span className="label">Set the trigger by</span>
            <Seg value={mode} onChange={setMode} items={[{ id: "pct", label: "% from average" }, { id: "price", label: "Price" }]} /></div>
          {mode === "pct"
            ? <Field label="Distance %"><input className="input num" value={pct} inputMode="decimal" onChange={(e) => setPct(e.target.value)} autoFocus /></Field>
            : <Field label="Trigger price"><input className="input num" value={price} inputMode="decimal" onChange={(e) => setPrice(e.target.value)} autoFocus /></Field>}
        </div>
        <Field label="Gap in rupees between trigger and limit"><input className="input num" value={gap} inputMode="decimal" placeholder="for example 5" onChange={(e) => setGap(e.target.value)} /></Field>
        <div className="grid grid-cols-3 gap-2 rounded-[8px] bg-bg p-3 text-[13px]">
          <div><div className="text-xs text-muted">Trigger</div><div className="num text-bright">{plan.trigger ? inr(plan.trigger) : "-"}</div></div>
          <div><div className="text-xs text-muted">Limit</div><div className="num text-bright">{plan.limit ? inr(plan.limit) : "-"}</div></div>
          <div><div className="text-xs text-muted">Price now</div><div className="num text-bright">{live ? inr(live) : "-"}</div></div>
        </div>
        <ErrorBox error={err ?? (plan.error && (gap || price) ? plan.error : null)} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy || !!plan.error}>{anyway ? "Place anyway" : "Place stop loss"}</button>
        </div>
      </form>
    </Modal>
  );
}
