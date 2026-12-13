import { createSignal, Show } from "solid-js";
import { api, asError, bookKey, brokerName, niceName, ocoLeft, orderId, posId, PRODUCT, type Acct, type Book, type Order, type Position } from "../api";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import { calm, isMarked, LEAVE_MS, mark, unmark, wait } from "../motion";
import { ConfirmDialog, ModifyDialog, StopLossDialog } from "./Dialogs";
import FillDialog from "./FillDialog";
import OrderDetail from "./OrderDetail";

// in the all-accounts view every confirmation names the account it will act on
const who = (a?: Acct) => (a ? ` · ${a.label}` : "");
const whose = (a?: Acct) => (a ? `Account: ${a.label} (${a.client})\n\n` : "");

/** Everything you can do to an order or a position, with its dialogs. Pages only draw tables. */
export function useOrderActions(positions: () => Position[]) {
  const app = useApp();
  const [view, setView] = createSignal<Order | null>(null);
  const [held, setHeld] = createSignal<Position | null>(null);
  const [edit, setEdit] = createSignal<Order | null>(null);
  const [fill, setFill] = createSignal<Order | null>(null);
  const [sl, setSl] = createSignal<Position | null>(null);
  const [exit, setExit] = createSignal<Position | "all" | null>(null);
  const [cancelAll, setCancelAll] = createSignal(false);
  const [conv, setConv] = createSignal<Position | null>(null);

  // The row pulses while the request travels. It leaves only after the broker accepts; refused, it simply stays.
  const cancel = async (o: Order) => {
    const id = orderId(o), account = o._acct?.id;
    if (isMarked(id)) return;
    mark(id, "sending");
    try {
      await api.cancel(o.variety, String(o.orderid), account);
      mark(id, "cancel");
      await wait(calm() ? 0 : LEAVE_MS);
      qc.setQueryData<Book>(bookKey(account), (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === o.orderid ? { ...x, _status: "cancelling", _open: false } : x)) });
      setTimeout(() => qc.invalidateQueries({ queryKey: bookKey(account) }), 1500);
    } catch (e) { app.fail(e); }
    finally { unmark(id); }
  };
  const doCancelAll = async () => {
    const waiting = (qc.getQueryData<Book>(["book"])?.orders ?? []).filter((o) => o._open && !o._app_only).map((o) => String(o.orderid));
    waiting.forEach((id) => mark(id, "sending"));
    try {
      const d = await api.cancelAll(); const b = d.results.find((r) => !r.ok);
      const accepted = d.results.filter((r) => r.ok).map((r) => String(r.orderid));
      // one after another, so the eye can follow them going; the refused ones stay where they are
      if (!calm() && accepted.length) {
        accepted.forEach((id, i) => setTimeout(() => mark(id, "cancel"), i * 60));
        await wait(accepted.length * 60 + LEAVE_MS);
      }
      if (b) app.fail(b.error); else if (d.results.length) app.good("Cancel sent", `${d.results.length} open order(s) are being cancelled.`); else if (!d.app_only) app.good("Nothing to cancel", "There are no open orders.");
      if (d.app_only) app.fail({ code: "OCO_KEPT", title: "OCO orders were NOT cancelled", message: `${d.app_only} OCO order(s) set in Angel One are still waiting.`, hint: "Cancel them in the Angel One app.", broker: "" });
      app.refresh();
      await qc.invalidateQueries({ queryKey: ["book"] });
    } catch (e) { app.fail(asError(e)); }
    finally { unmark(...waiting); }
  };
  const doExit = async (one: Position | null) => {
    // the rows being closed pulse until the answer is back
    const closing = one ? [posId(one)] : positions().filter((p) => p.open).map(posId);
    closing.forEach((k) => mark(k, "exit"));
    try {
      const d = await api.exit(one?.key ?? "", undefined, true, one?._acct?.id); const b = d.results.find((r) => !r.ok);
      if (b) app.fail(one?._acct && b.error ? { ...b.error, title: `${one._acct.label}: ${b.error.title}` } : b.error); else app.good(d.results.length ? "Exit orders sent" : "Nothing to exit", d.results.length ? `${d.results.length} market order(s) sent to close your positions.` : "There are no open positions.");
      const left = d.results.reduce((s, r) => s + (r.oco_left ?? 0), 0);
      if (left) app.fail(ocoLeft(left));
      app.refresh();
    } catch (e) { app.fail(asError(e)); }
    finally { setTimeout(() => unmark(...closing), 900); }
  };

  const doConvert = async (p: Position) => {
    try {
      const d = await api.convert(p.key, p._acct?.id);
      app.good("Position converted", `${p._acct ? p._acct.label + ": " : ""}${p.symbol} is now ${PRODUCT[d.product] ?? d.product}. Check that its stop loss uses the same product.`);
      app.refresh();
    } catch (e) { app.fail(asError(e)); }
  };

  const Convert = (props: { p: Position }) => {
    const conv = props.p;
    const next = conv.product === "INTRADAY" ? (["NFO", "BFO", "MCX"].includes(conv.exchange) ? "CARRYFORWARD" : "DELIVERY") : "INTRADAY";
    return (
      <ConfirmDialog title={`Convert ${niceName(conv)}${who(conv._acct)}`} action={`Convert to ${PRODUCT[next]}`} onClose={() => setConv(null)} onYes={() => doConvert(conv)}
        body={`${whose(conv._acct)}All ${Math.abs(conv.net)} units move from ${PRODUCT[conv.product] ?? conv.product} to ${PRODUCT[next]}.
The money needed changes with the product.

Stop loss orders do not move with it: afterwards, cancel the old one and place it again.${next === "INTRADAY" ? " Intraday positions are closed by ${brokerName} automatically near the end of the day." : ""}`} />
    );
  };
  const Exit = (props: { what: Position | "all" }) => {
    const what = props.what;
    const hasOco = () => (what === "all" ? positions().some((p) => p.open && (p.oco_qty ?? 0) > 0) : (what.oco_qty ?? 0) > 0);
    const warning = () => (hasOco() ? "\n\nExecutor does not cancel the OCO order set in Angel One. After the exit, check in the Angel One app that it is gone, or it can open a new position." : "");
    return (
      <ConfirmDialog tone={what === "all" ? undefined : what.net > 0 ? "sell" : "buy"} title={what === "all" ? "Exit all positions" : `Exit ${niceName(what)}${who(what._acct)}`} action="Exit with market orders" onClose={() => setExit(null)}
        onYes={() => doExit(what === "all" ? null : what)}
        body={(what === "all"
          ? "Every open position is closed with a market order. Orders still waiting, such as stop losses, are cancelled first.\n\nThis goes straight to the exchange."
          : `${whose(what._acct)}${what.net > 0 ? "Sell" : "Buy"} ${Math.abs(what.net)} units at market to close the position.\nOrders still waiting on this instrument, such as a stop loss, are cancelled first.\n\nThis goes straight to the exchange.`) + warning()} />
    );
  };

  const on = { modify: setEdit, cancel, manage: setFill, addSl: setSl, exit: setExit };
  const Dialogs = () => (
    <>
      <Show when={view()} keyed>{(o) => <OrderDetail order={o} positions={positions()} onClose={() => setView(null)} on={on} />}</Show>
      <Show when={held()} keyed>{(p) => <OrderDetail position={p} positions={positions()} onClose={() => setHeld(null)} on={on} />}</Show>
      <Show when={edit()} keyed>{(o) => <ModifyDialog order={o} onClose={() => setEdit(null)} />}</Show>
      <Show when={fill()} keyed>{(o) => <FillDialog order={o} positions={o._acct?.positions ?? positions()} onClose={() => setFill(null)} />}</Show>
      <Show when={sl()} keyed>{(p) => <StopLossDialog pos={p} onClose={() => setSl(null)} />}</Show>
      <Show when={cancelAll()}><ConfirmDialog title="Cancel all open orders" action="Cancel all orders" onClose={() => setCancelAll(false)} onYes={doCancelAll} body="Every order that is still open or waiting for its trigger is cancelled." /></Show>
      <Show when={conv()} keyed>{(p) => <Convert p={p} />}</Show>
      <Show when={exit()} keyed>{(what) => <Exit what={what} />}</Show>
    </>
  );
  return { orders: { modify: setEdit, cancel, manage: setFill, view: setView }, positions: { addSl: setSl, exit: setExit, convert: setConv, view: setHeld }, askCancelAll: () => setCancelAll(true), askExitAll: () => setExit("all"), Dialogs };
}
