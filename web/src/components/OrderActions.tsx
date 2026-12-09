import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, ocoLeft, PRODUCT, type Book, type Order, type Position } from "../api";
import { useApp } from "../store";
import { ConfirmDialog, ModifyDialog, StopLossDialog } from "./Dialogs";
import FillDialog from "./FillDialog";

/** Everything you can do to an order or a position, with its dialogs. Pages only draw tables. */
export function useOrderActions(positions: Position[]) {
  const { fail, good, refresh } = useApp();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<Order | null>(null);
  const [fill, setFill] = useState<Order | null>(null);
  const [sl, setSl] = useState<Position | null>(null);
  const [exit, setExit] = useState<Position | "all" | null>(null);
  const [cancelAll, setCancelAll] = useState(false);
  const [conv, setConv] = useState<Position | null>(null);

  // The row changes the moment you press Cancel. The exchange's answer arrives on the live order feed.
  const cancel = async (o: Order) => {
    const before = qc.getQueryData<Book>(["book"]);
    qc.setQueryData<Book>(["book"], (b) => b && { ...b, orders: b.orders.map((x) => (x.orderid === o.orderid ? { ...x, _status: "cancelling", _open: false } : x)) });
    try {
      await api.cancel(o.variety, String(o.orderid));
      setTimeout(() => qc.invalidateQueries({ queryKey: ["book"] }), 1500);
    } catch (e) { qc.setQueryData(["book"], before); fail(e); }
  };
  const doCancelAll = async () => {
    try {
      const d = await api.cancelAll(); const b = d.results.find((r) => !r.ok);
      if (b) fail(b.error); else if (d.results.length) good("Cancel sent", `${d.results.length} open order(s) are being cancelled.`); else if (!d.app_only) good("Nothing to cancel", "There are no open orders.");
      if (d.app_only) fail({ code: "OCO_KEPT", title: "OCO orders were NOT cancelled", message: `${d.app_only} OCO order(s) set in Angel One are still waiting.`, hint: "Cancel them in the Angel One app.", broker: "" });
      refresh();
    } catch (e) { fail(asError(e)); }
  };
  const doExit = async (key: string) => {
    try {
      const d = await api.exit(key); const b = d.results.find((r) => !r.ok);
      if (b) fail(b.error); else good(d.results.length ? "Exit orders sent" : "Nothing to exit", d.results.length ? `${d.results.length} market order(s) sent to close your positions.` : "There are no open positions.");
      const left = d.results.reduce((s, r) => s + (r.oco_left ?? 0), 0);
      if (left) fail(ocoLeft(left));
      refresh();
    } catch (e) { fail(asError(e)); }
  };

  const doConvert = async (p: Position) => {
    try {
      const d = await api.convert(p.key);
      good("Position converted", `${p.symbol} is now ${PRODUCT[d.product] ?? d.product}. Check that its stop loss uses the same product.`);
      refresh();
    } catch (e) { fail(asError(e)); }
  };
  const newProduct = conv ? (conv.product === "INTRADAY" ? (["NFO", "BFO", "MCX"].includes(conv.exchange) ? "CARRYFORWARD" : "DELIVERY") : "INTRADAY") : "";

  const exitHasOco = exit === "all" ? positions.some((p) => p.open && (p.oco_qty ?? 0) > 0) : (exit?.oco_qty ?? 0) > 0;
  const ocoWarning = exitHasOco ? "\n\nExecutor does not cancel the OCO order set in Angel One. After the exit, check in the Angel One app that it is gone, or it can open a new position." : "";
  const dialogs = (
    <>
      {edit && <ModifyDialog order={edit} onClose={() => setEdit(null)} />}
      {fill && <FillDialog order={fill} positions={positions} onClose={() => setFill(null)} />}
      {sl && <StopLossDialog pos={sl} onClose={() => setSl(null)} />}
      {cancelAll && <ConfirmDialog title="Cancel all open orders" action="Cancel all orders" onClose={() => setCancelAll(false)} onYes={doCancelAll} body="Every order that is still open or waiting for its trigger is cancelled." />}
      {conv && <ConfirmDialog title={`Convert ${conv.symbol}`} action={`Convert to ${PRODUCT[newProduct]}`} onClose={() => setConv(null)} onYes={() => doConvert(conv)}
        body={`All ${Math.abs(conv.net)} units move from ${PRODUCT[conv.product] ?? conv.product} to ${PRODUCT[newProduct]}.
The money needed changes with the product.

Stop loss orders do not move with it: afterwards, cancel the old one and place it again.${newProduct === "INTRADAY" ? " Intraday positions are closed by Angel One automatically near the end of the day." : ""}`} />}
      {exit && (
        <ConfirmDialog title={exit === "all" ? "Exit all positions" : `Exit ${exit.symbol}`} action="Exit with market orders" onClose={() => setExit(null)}
          onYes={() => doExit(exit === "all" ? "" : exit.key)}
          body={(exit === "all"
            ? "Every open position is closed with a market order. Orders still waiting, such as stop losses, are cancelled first.\n\nThis goes straight to the exchange."
            : `${exit.net > 0 ? "SELL" : "BUY"} ${Math.abs(exit.net)} units at market to close the position.\nOrders still waiting on this instrument, such as a stop loss, are cancelled first.\n\nThis goes straight to the exchange.`) + ocoWarning} />
      )}
    </>
  );
  return { orders: { modify: setEdit, cancel, manage: setFill }, positions: { addSl: setSl, exit: setExit, convert: setConv }, askCancelAll: () => setCancelAll(true), askExitAll: () => setExit("all"), dialogs };
}
