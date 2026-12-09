import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, asError, expiryShort, inr, isDeriv, niceName, num, PRODUCT, type ApiError, type Gtt, type Instr, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useLtp } from "../ticks";
import { ConfirmDialog } from "../components/Dialogs";
import { Badge, Empty, ErrorBox, Modal, Seg, Th } from "../components/ui";

const STATUS: Record<string, string> = { NEW: "Waiting", ACTIVE: "Waiting", SENTTOEXCHANGE: "Fired, sent to exchange", CANCELLED: "Cancelled" };
const isOco = (r: Gtt) => num(r.stoplosstriggerprice) > 0 || String(r.gttType ?? "").toUpperCase() === "OCO";

export default function GttPage() {
  const { loggedIn, good, fail } = useApp();
  const qc = useQueryClient();
  const book = useBook();
  const q = useQuery({ queryKey: ["gtt"], queryFn: api.gtt, enabled: loggedIn, refetchInterval: 5000, retry: false });
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line
  const [form, setForm] = useState<Gtt | "new" | null>(null);
  const [drop, setDrop] = useState<Gtt | null>(null);
  const rows = q.data ?? [];

  const cancel = async (r: Gtt) => {
    try {
      await api.gttCancel({ id: String(r.id), symboltoken: r.symboltoken, exchange: r.exchange });
      good("GTT cancelled", r.tradingsymbol);
      qc.invalidateQueries({ queryKey: ["gtt"] });
    } catch (e) { fail(e); }
  };

  return (
    <div className="page mx-auto flex h-full max-w-[1500px] flex-col gap-2.5 px-5 pb-3 pt-3.5">
      <div className="flex flex-wrap items-center gap-4">
        <h1 className="text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>GTT rules</h1>
        <span className="num text-xs text-muted">{rows.length} active</span>
        <div className="flex-1" />
        <button className="btn-primary !py-1.5 text-xs" disabled={!loggedIn} onClick={() => setForm("new")}>New GTT</button>
      </div>
      <div className="rounded-[8px] bg-warn px-3 py-2 text-[13px] text-warn-ink">
        A GTT rule waits at Angel One and sends its order when the price touches the trigger. Angel's API documents promise this only for shares
        (NSE and BSE, Delivery or Margin), so it may refuse futures and options. OCO orders you set in the Angel One app are not GTT rules and do not appear here.
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-[10px] border border-line bg-panel">
        {!loggedIn ? <Empty>Log in to see GTT rules.</Empty> : q.isLoading ? <Empty>Loading...</Empty> :
          q.isError ? <div className="p-4"><ErrorBox error={asError(q.error)} /></div> :
          !rows.length ? <Empty>No active GTT rules.</Empty> : (
            <table className="w-full text-[13px]">
              <thead><tr><Th>Instrument</Th><Th>Side</Th><Th n>Qty.</Th><Th n>Target / price</Th><Th n>Stop loss</Th><Th>Status</Th><Th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={String(r.id)} className="border-t border-line">
                    <td className="px-3 py-2 text-bright">{niceName(r)} <span className="text-xs text-muted">{expiryShort(r._expiry)} {PRODUCT[r.producttype] ?? r.producttype}</span></td>
                    <td className="px-3 py-2"><Badge tone={r.transactiontype === "BUY" ? "up" : "down"}>{r.transactiontype}</Badge></td>
                    <td className="num px-3 py-2 text-right">{num(r.qty)}</td>
                    <td className="num px-3 py-2 text-right">at {inr(num(r.triggerprice))} <span className="text-muted">limit {inr(num(r.price))}</span></td>
                    <td className="num px-3 py-2 text-right">{isOco(r) ? <>at {inr(num(r.stoplosstriggerprice))} <span className="text-muted">limit {inr(num(r.stoplossprice))}</span></> : <span className="text-muted">none</span>}</td>
                    <td className="px-3 py-2 text-muted">{STATUS[r.status] ?? r.status}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <button className="mini" onClick={() => setForm(r)}>Modify</button>
                      <button className="mini mini-down ml-1.5" onClick={() => setDrop(r)}>Cancel</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>
      {form && <GttDialog rule={form === "new" ? null : form} positions={book.data?.positions ?? []} onClose={() => setForm(null)} />}
      {drop && <ConfirmDialog title="Cancel this GTT rule" action="Cancel the rule" onClose={() => setDrop(null)} onYes={() => cancel(drop)}
        body={`${drop.transactiontype} ${num(drop.qty)} ${drop.tradingsymbol}\n\nAfter this, nothing is sent when the price touches its trigger.`} />}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0"><span className="label">{label}</span>{children}</label>;
}

type Target = { exchange: string; token: string; symbol: string; side: "BUY" | "SELL"; product: string; ltp: number; lot: number };

function GttDialog({ rule, positions, onClose }: { rule: Gtt | null; positions: Position[]; onClose: () => void }) {
  const { good } = useApp();
  const qc = useQueryClient();
  // intraday positions are left out: a GTT would not close them and would open a new position instead
  const open = positions.filter((p) => p.open && p.product !== "INTRADAY");
  const [source, setSource] = useState<"pos" | "search">(open.length ? "pos" : "search");
  const [key, setKey] = useState(open[0]?.key ?? "");
  const [find, setFind] = useState("");
  const [inst, setInst] = useState<Instr | null>(null);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [shareProduct, setShareProduct] = useState("DELIVERY");
  const [oco, setOco] = useState(rule ? isOco(rule) : true);
  const start = (v: unknown) => (num(v) > 0 ? String(num(v)) : "");
  const [qty, setQty] = useState(start(rule?.qty));
  const [trig, setTrig] = useState(start(rule?.triggerprice));
  const [price, setPrice] = useState(start(rule?.price));
  const [slTrig, setSlTrig] = useState(start(rule?.stoplosstriggerprice));
  const [slPrice, setSlPrice] = useState(start(rule?.stoplossprice));
  const [review, setReview] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const hits = useQuery({ queryKey: ["search", find], queryFn: () => api.search(find), enabled: !rule && source === "search" && find.length >= 2 && !inst, retry: false });

  const pos = open.find((p) => p.key === key);
  const target: Target | null = rule
    ? { exchange: rule.exchange, token: rule.symboltoken, symbol: rule.tradingsymbol, side: rule.transactiontype, product: rule.producttype, ltp: 0, lot: rule._lot ?? 1 }
    : source === "pos"
      ? pos ? { exchange: pos.exchange, token: pos.token, symbol: pos.symbol, side: pos.net > 0 ? "SELL" : "BUY", product: pos.product, ltp: pos.ltp, lot: pos._lot ?? 1 } : null
      : inst ? { exchange: inst.exchange, token: inst.token, symbol: inst.symbol, side, product: isDeriv(inst.exchange) ? "CARRYFORWARD" : shareProduct, ltp: 0, lot: inst.lot } : null;

  useEffect(() => { if (target) api.watch([{ exchange: target.exchange, token: target.token }]).catch(() => {}); }, [target?.exchange, target?.token]); // eslint-disable-line
  const ltp = useLtp(target?.exchange, target?.token) ?? target?.ltp ?? 0;
  const units = qty || (!rule && source === "pos" && pos ? String(Math.abs(pos.net)) : "");

  const body = () => ({
    id: rule ? String(rule.id) : undefined,
    exchange: target!.exchange, symboltoken: target!.token, tradingsymbol: target!.symbol, transactiontype: target!.side, producttype: target!.product,
    qty: units, triggerprice: trig, price, ltp,
    ...(oco ? { gttType: "OCO", stoplosstriggerprice: slTrig, stoplossprice: slPrice } : {}),
  });
  const problem = !target ? "Pick the instrument." : !(num(units) >= 1) ? "Enter the quantity." : target.lot > 1 && num(units) % target.lot !== 0 ? `Quantity must be a whole number of lots (${target.lot} units each).` : null;
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const d = rule ? await api.gttModify(body()) : await api.gttCreate(body());
      if (!d.warning) good(rule ? "GTT changed" : "GTT created", `${target!.side} ${units} ${target!.symbol}. ${oco ? "Read back from Angel One: it has a stop loss side." : "Read back from Angel One."}`);
      qc.invalidateQueries({ queryKey: ["gtt"] }); onClose();
    } catch (e) { setErr(asError(e)); setReview(false); } finally { setBusy(false); }
  };

  return (
    <Modal title={rule ? `Modify GTT: ${rule.tradingsymbol}` : "New GTT rule"} onClose={onClose} width={520}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (problem) return; if (review) send(); else setReview(true); }}>
        {!rule && (
          <>
            <Seg value={source} onChange={(v) => { setSource(v); setQty(""); setReview(false); }} items={[{ id: "pos", label: "Protect an open position" }, { id: "search", label: "Any instrument" }]} />
            {source === "pos" ? (
              open.length ? <Field label="Position (intraday ones cannot take a GTT)">
                <select className="input" value={key} onChange={(e) => { setKey(e.target.value); setQty(""); setReview(false); }}>
                  {open.map((p) => <option key={p.key} value={p.key}>{p.symbol} ({p.net > 0 ? "bought" : "sold"} {Math.abs(p.net)})</option>)}
                </select></Field>
                : <p className="text-[13px] text-muted">No Carry forward or Delivery position is open.</p>
            ) : (
              <>
                <Field label="Instrument">
                  <input className="input" value={inst ? inst.symbol : find} placeholder="Search, for example SBIN or NIFTY 26000 CE"
                    onChange={(e) => { setInst(null); setFind(e.target.value); setReview(false); }} /></Field>
                {!inst && find.length >= 2 && <div className="max-h-[150px] overflow-y-auto rounded-[6px] border border-line-input">
                  {(hits.data ?? []).slice(0, 15).map((i) => <button type="button" key={i.exchange + i.token} className="block w-full px-3 py-1 text-left text-[13px] hover:bg-sel" onClick={() => setInst(i)}>{i.symbol} <span className="text-xs text-muted">{i.exchange}</span></button>)}
                </div>}
                <div className="grid grid-cols-2 gap-3">
                  <div><span className="label">Order to send</span><Seg value={side} onChange={(v) => { setSide(v); setReview(false); }} items={[{ id: "BUY", label: "Buy", tone: "up" }, { id: "SELL", label: "Sell", tone: "down" }]} /></div>
                  {inst && !isDeriv(inst.exchange) && <div><span className="label">Product</span><Seg value={shareProduct} onChange={setShareProduct} items={[{ id: "DELIVERY", label: "Delivery" }, { id: "MARGIN", label: "Margin" }]} /></div>}
                </div>
              </>
            )}
            <Seg value={oco ? 1 : 0} onChange={(v) => { setOco(v === 1); setReview(false); }} items={[{ id: 1, label: "Stop loss + target (OCO)" }, { id: 0, label: "One trigger price" }]} />
          </>
        )}
        {target && <p className="text-[13px] text-ink2">{target.side} order on {target.symbol} ({PRODUCT[target.product] ?? target.product}). Price now: <span className="num text-bright">{ltp ? inr(ltp) : "-"}</span></p>}
        <Field label={`Quantity (units${target && target.lot > 1 ? `, lot ${target.lot}` : ""})`}><input className="input num" value={units} inputMode="numeric" onChange={(e) => { setQty(e.target.value); setReview(false); }} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={oco ? "Target trigger" : "Trigger price"}><input className="input num" value={trig} inputMode="decimal" onChange={(e) => { setTrig(e.target.value); setReview(false); }} /></Field>
          <Field label={oco ? "Target limit" : "Limit price"}><input className="input num" value={price} inputMode="decimal" onChange={(e) => { setPrice(e.target.value); setReview(false); }} /></Field>
          {oco && <Field label="Stop loss trigger"><input className="input num" value={slTrig} inputMode="decimal" onChange={(e) => { setSlTrig(e.target.value); setReview(false); }} /></Field>}
          {oco && <Field label="Stop loss limit"><input className="input num" value={slPrice} inputMode="decimal" onChange={(e) => { setSlPrice(e.target.value); setReview(false); }} /></Field>}
        </div>
        {review && target && <p className="rounded-[8px] bg-bg px-3 py-2 text-[13px] text-bright">
          {target.side} {units} {target.symbol}: {oco ? "target" : "send"} when the price touches {trig} (limit {price}){oco ? `, or stop loss when it touches ${slTrig} (limit ${slPrice})` : ""}.
          {" "}Press again to send this to Angel One.
        </p>}
        {problem && target && <p className="text-xs text-down">{problem}</p>}
        <ErrorBox error={err} />
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-ghost" onClick={onClose}>Back</button>
          <button type="submit" className="btn-primary" disabled={busy || !!problem}>{review ? "Send to Angel One" : "Review"}</button>
        </div>
      </form>
    </Modal>
  );
}
