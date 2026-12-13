import { createSignal, Show, type JSX } from "solid-js";
import Hash from "lucide-solid/icons/hash";
import KeyRound from "lucide-solid/icons/key-round";
import Lock from "lucide-solid/icons/lock";
import ShieldCheck from "lucide-solid/icons/shield-check";
import Entry from "./Field";
import { api, asError, bookKey, isKite, isKotak, inr, niceName, num, type Acct, type ApiError, type Book, type Order, type Position } from "../api";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import { useLtp } from "../ticks";
import { loadGap, saveGap, slPlan } from "../slmath";
import { ErrorBox, Modal, NumBox, Seg, type Tone } from "./ui";

function Row(props: { children: JSX.Element }) {
  return <div class="flex gap-2.5">{props.children}</div>;
}
function Field(props: { label: string; children: JSX.Element }) {
  return <label class="block min-w-0 flex-1"><span class="label">{props.label}</span>{props.children}</label>;
}

/** Which account a dialog will act on, in the all-accounts view. */
export function Whose(props: { a?: Acct }) {
  return <Show when={props.a}><p class="acct-line">Account <b>{props.a!.label}</b><span class="num">{props.a!.client}</span></p></Show>;
}

/** Zerodha signs you in on its own page; Executor only needs the key and secret of your Kite Connect app. */
function KiteLogin(props: { onClose: () => void }) {
  const app = useApp();
  const saved = () => app.session?.saved;
  const [key, setKey] = createSignal(saved()?.apiKey ?? "");
  const [secret, setSecret] = createSignal("");
  const [client, setClient] = createSignal(saved()?.client ?? "");
  const [pasted, setPasted] = createSignal("");
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await f(); } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  const login = () => api.login({ api_key: key(), api_secret: secret(), client: client(), pin: "", totp: "" });
  const go = () => run(async () => { const r = await login(); if (r.loginUrl) location.href = r.loginUrl; });
  const finish = () => run(async () => { await login(); await api.kiteSession(pasted()); app.refresh(); props.onClose(); });
  return (
    <Modal title="Log in to Zerodha" onClose={props.onClose} width={480}>
      <form class="space-y-3.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Entry label="API key" icon={KeyRound} mono value={key()} onChange={setKey} placeholder="From kite.trade, your app" />
        <Entry label="API secret" icon={Lock} mono secret value={secret()} onChange={setSecret} placeholder={saved()?.apiSecret ? "Saved" : "From the same app"} />
        <Entry label="Zerodha user ID" icon={Hash} mono value={client()} onChange={setClient} placeholder="AB1234" />
        <p class="text-[12px] text-muted">On kite.trade, set your app's redirect URL to <b class="num text-text">{location.origin}/kite/callback</b>. Zerodha asks you to log in once a day.</p>
        <ErrorBox error={err()} />
        <div class="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class="btn-primary" disabled={busy()}>{busy() ? "Opening..." : "Log in with Zerodha"}</button>
        </div>
        <details class="border-t border-line pt-3">
          <summary class="cursor-pointer text-[13px] font-semibold text-bright">The page did not come back?</summary>
          <p class="mb-2 mt-1.5 text-[12px] text-muted">After signing in, copy the whole address from the browser and paste it here.</p>
          <div class="flex gap-2">
            <input class="input num flex-1" value={pasted()} onInput={(e) => setPasted(e.currentTarget.value)} placeholder="...request_token=..." aria-label="Redirected address" />
            <button type="button" class="btn-ghost" disabled={busy() || !pasted()} onClick={finish}>Finish login</button>
          </div>
        </details>
      </form>
    </Modal>
  );
}

/** Kotak Neo takes a TOTP and then the MPIN; with the TOTP secret saved it can log in by itself. */
function KotakLogin(props: { onClose: () => void }) {
  const app = useApp();
  const saved = () => app.session?.saved;
  const [key, setKey] = createSignal("");
  const [mobile, setMobile] = createSignal(saved()?.mobile ?? "");
  const [client, setClient] = createSignal(saved()?.client ?? "");
  const [pin, setPin] = createSignal("");
  const [totp, setTotp] = createSignal("");
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await api.login({ api_key: key(), client: client(), pin: pin(), totp: totp(), mobile: mobile() });
      app.refresh(); props.onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="Log in to Kotak Neo" onClose={props.onClose} width={480}>
      <form class="space-y-3.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Entry label="Access token" icon={KeyRound} mono secret value={key()} onChange={setKey} placeholder={saved()?.apiKey ? "Saved" : "Neo app, More, Trade API"} />
        <div class="grid grid-cols-2 gap-3">
          <Entry label="Mobile number" icon={Hash} mono value={mobile()} onChange={setMobile} placeholder="+91..." />
          <Entry label="Client code (UCC)" icon={Hash} mono value={client()} onChange={setClient} placeholder="ABC12" />
          <Entry label="MPIN" icon={Lock} mono secret value={pin()} onChange={setPin} placeholder={saved()?.pin ? "Saved" : "6 digits"} />
          <Entry label="TOTP code" icon={ShieldCheck} mono optional={saved()?.totpAuto} value={totp()} inputmode="numeric" placeholder="6 digits" onChange={(v) => setTotp(v.replace(/\D/g, "").slice(0, 6))} />
        </div>
        <p class="text-[12px] text-muted">Orders are accepted only from the static IP registered for your app in the Neo app.</p>
        <ErrorBox error={err()} />
        <div class="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class="btn-primary min-w-[96px]" disabled={busy()}>{busy() ? "Logging in..." : "Log in"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function LoginDialog(props: { onClose: () => void }) {
  if (isKotak) return <KotakLogin onClose={props.onClose} />;
  return <Show when={isKite} fallback={<AngelLogin onClose={props.onClose} />}><KiteLogin onClose={props.onClose} /></Show>;
}

function AngelLogin(props: { onClose: () => void }) {
  const app = useApp();
  const saved = () => app.session?.saved;
  const [key, setKey] = createSignal(saved()?.apiKey ?? "");
  const [client, setClient] = createSignal(saved()?.client ?? "");
  const [pin, setPin] = createSignal("");
  const [totp, setTotp] = createSignal("");
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const keyKnown = !!key();
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await api.login({ api_key: key(), client: client(), pin: pin(), totp: totp() });
      app.refresh(); props.onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="Log in to Angel One" onClose={props.onClose} width={460}>
      <form class="space-y-3.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Entry label="API key" icon={KeyRound} mono value={key()} onChange={setKey} placeholder="From SmartAPI, My Apps" autoFocus={!keyKnown} />
        <div class="grid grid-cols-2 gap-3">
          <Entry label="Client code" icon={Hash} mono value={client()} onChange={setClient} placeholder="A123456" />
          <Entry label="PIN" icon={Lock} mono secret value={pin()} onChange={setPin} placeholder={saved()?.pin ? "Saved in .env" : "4 digits"} />
        </div>
        <Entry label="TOTP code" icon={ShieldCheck} mono optional={saved()?.totpAuto} value={totp()} inputmode="numeric" autoFocus={keyKnown} placeholder="6 digits"
          hint={saved()?.totpAuto ? "The saved secret is used if you leave this empty." : "From your authenticator app."} onChange={(v) => setTotp(v.replace(/\D/g, "").slice(0, 6))} />
        <ErrorBox error={err()} />
        <div class="flex justify-end gap-2 border-t border-line pt-3">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class="btn-primary min-w-[96px]" disabled={busy()}>{busy() ? "Logging in..." : "Log in"}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog(props: { title: string; body: JSX.Element; action: string; onYes: () => void; onClose: () => void; tone?: Tone }) {
  // taken now: closing removes what they were worked out from
  const yes = () => { const run = props.onYes; props.onClose(); run(); };
  return (
    <Modal title={props.title} onClose={props.onClose} tone={props.tone}>
      <div class="whitespace-pre-line text-[13px] text-text">{props.body}</div>
      <div class="mt-5 flex justify-end gap-2">
        <button class="btn-ghost" onClick={() => props.onClose()}>Back</button>
        <button class={props.tone === "buy" ? "btn-buy" : props.tone === "sell" ? "btn-sell" : "btn-primary"} onClick={yes} ref={(el) => queueMicrotask(() => el.focus())}>{props.action}</button>
      </div>
    </Modal>
  );
}

export function ModifyDialog(props: { order: Order; onClose: () => void }) {
  const app = useApp();
  const order = props.order; // the order as it was when the dialog opened
  const lim = order.ordertype === "LIMIT" || order.ordertype === "STOPLOSS_LIMIT";
  const sl = order.ordertype.startsWith("STOPLOSS");
  const [qty, setQty] = createSignal(String(num(order.quantity)));
  const [price, setPrice] = createSignal(String(num(order.price)));
  const [trig, setTrig] = createSignal(String(num(order.triggerprice)));
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const go = async () => {
    setBusy(true); setErr(null);
    const q = qty(), p = price(), t = trig();
    try {
      await api.modify({
        orderid: String(order.orderid), variety: order.variety, exchange: order.exchange, tradingsymbol: order.tradingsymbol, symboltoken: order._token ?? order.symboltoken ?? "",
        ordertype: order.ordertype, producttype: order.producttype, duration: order.duration || "DAY", transactiontype: order.transactiontype,
        quantity: q, price: lim ? p : "0", triggerprice: sl ? t : "0",
      }, order._acct?.id);
      // the row shows the new values at once; the exchange's confirmation arrives on the live order feed
      qc.setQueryData<Book>(bookKey(order._acct?.id), (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === order.orderid ? { ...x, quantity: q, price: lim ? p : x.price, triggerprice: sl ? t : x.triggerprice } : x)) });
      app.good("Order modified", `${order.tradingsymbol} updated. The exchange will confirm it in the Orders page.`);
      setTimeout(() => qc.invalidateQueries({ queryKey: bookKey(order._acct?.id) }), 1500);
      props.onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Modify ${order.transactiontype === "BUY" ? "buy" : "sell"} order · ${niceName(order)}`} onClose={props.onClose} width={560} tone={order.transactiontype === "BUY" ? "buy" : "sell"}>
      <form class="space-y-3" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Whose a={order._acct} />
        <Row>
          <Field label="Quantity (units)"><NumBox value={qty()} onChange={setQty} step={order._lot || 1} min={order._lot || 1} autoFocus={!sl} /></Field>
          {lim && <Field label={sl ? "Limit price" : "Price"}><NumBox value={price()} onChange={setPrice} step={0.05} /></Field>}
          {sl && <Field label="Trigger price"><NumBox value={trig()} onChange={setTrig} step={0.05} autoFocus /></Field>}
        </Row>
        <ErrorBox error={err()} />
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class={order.transactiontype === "BUY" ? "btn-buy" : "btn-sell"} disabled={busy()}>Modify order</button>
        </div>
      </form>
    </Modal>
  );
}

export function StopLossDialog(props: { pos: Position; onClose: () => void }) {
  const app = useApp();
  const pos = props.pos; // the position as it was when the dialog opened
  const tick = useLtp(() => pos.exchange, () => pos.token);
  const live = () => tick() ?? pos.ltp;
  const long = pos.net > 0;
  const [mode, setMode] = createSignal<"pct" | "price">("pct");
  const [pct, setPct] = createSignal("20");
  const [price, setPrice] = createSignal("");
  const [gap, setGap] = createSignal(loadGap());
  const [err, setErr] = createSignal<ApiError | string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const side = long ? "sell" : "buy";
  // the server said a stop loss is already there: pressing again places it on purpose
  const anyway = () => { const e = err(); return typeof e === "object" && e?.code === "SL_EXISTS"; };
  // a long position was bought, so the stop loss sits below its average price; a short sits above
  const plan = () => slPlan({ entryIsBuy: long, ref: pos.avg || live(), mode: mode(), pct: pct(), price: price(), gap: gap(), tick: 0.05 });
  const go = async () => {
    const p = plan(), again = anyway();
    if (p.error) return setErr(p.error);
    setBusy(true); setErr(null);
    try {
      saveGap(gap());
      const d = await api.stoploss({ key: pos.key, trigger: p.trigger.toFixed(2), price: p.limit.toFixed(2), allow_extra: again }, pos._acct?.id);
      const n = d.orders.length;
      if (d.error) app.fail({ ...d.error, title: `Only ${n} stop loss order${n > 1 ? "s" : ""} went out. ${d.unsent} units are NOT protected`, message: `${d.error.title}. ${d.error.message}` });
      else app.good("Stop loss placed", `${pos.symbol}: ${side} ${Math.abs(pos.net)} units. Trigger ${inr(p.trigger)}, limit ${inr(p.limit)}${n > 1 ? `, sent as ${n} orders` : ""}.`);
      qc.invalidateQueries({ queryKey: bookKey(pos._acct?.id) }); app.refresh(); props.onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Stop loss for ${niceName(pos)}`} onClose={props.onClose} width={480} tone={long ? "sell" : "buy"}>
      <form class="space-y-4" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <Whose a={pos._acct} />
        <p class="text-[13px] text-ink2">
          Holding <b class="num text-bright">{pos.net}</b> at <b class="num text-bright">{inr(pos.avg)}</b>. This places a {side} stop loss for {Math.abs(pos.net)}.
        </p>
        {(pos.oco_qty ?? 0) > 0 && <p class="rounded-md bg-warn px-3 py-2 text-[13px] text-warn-ink">
          An OCO order set in Angel One already covers {pos.oco_qty} units. If you add this stop loss as well, both can fill and leave you with a new position.
        </p>}
        <div class="grid grid-cols-2 gap-3">
          <div><span class="label">Set the trigger by</span>
            <Seg value={mode()} onChange={setMode} items={[{ id: "pct", label: "% from average" }, { id: "price", label: "Price" }]} /></div>
          <Show when={mode() === "pct"} fallback={<Field label="Trigger price"><NumBox value={price()} onChange={setPrice} step={0.05} seed={live()} autoFocus /></Field>}>
            <Field label="Distance"><NumBox value={pct()} onChange={setPct} step={1} unit="%" autoFocus /></Field>
          </Show>
        </div>
        <Field label="Gap between trigger and limit"><NumBox value={gap()} onChange={setGap} step={0.5} unit="Rs" placeholder="e.g. 5" /></Field>
        <div class="grid grid-cols-3 gap-2 rounded-md border border-line bg-field p-3 text-[13px]">
          <div><div class="sect">Trigger</div><div class="num text-[15px] font-medium text-bright">{plan().trigger ? inr(plan().trigger) : "-"}</div></div>
          <div><div class="sect">Limit</div><div class="num text-[15px] font-medium text-bright">{plan().limit ? inr(plan().limit) : "-"}</div></div>
          <div><div class="sect">Price now</div><div class="num text-[15px] font-medium text-bright">{live() ? inr(live()) : "-"}</div></div>
        </div>
        <ErrorBox error={err() ?? (plan().error && (gap() || price()) ? plan().error : null)} />
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class={long ? "btn-sell" : "btn-buy"} disabled={busy() || !!plan().error}>{anyway() ? "Place anyway" : "Place stop loss"}</button>
        </div>
      </form>
    </Modal>
  );
}
