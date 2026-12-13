import { createEffect, createMemo, createSignal, For, Show, untrack, type JSX } from "solid-js";
import Info from "lucide-solid/icons/info";
import Pencil from "lucide-solid/icons/pencil";
import Plus from "lucide-solid/icons/plus";
import Target from "lucide-solid/icons/target";
import X from "lucide-solid/icons/x";
import { api, asError, brokerName, isKite, expiryShort, inr, isDeriv, niceName, num, PRODUCT, type ApiError, type Gtt, type Instr, type Position } from "../api";
import { useApp } from "../store";
import { createQuery, queryClient as qc } from "../query";
import { useShown } from "../screen";
import { want } from "../watch";
import { useBook } from "../hooks";
import { useLtp } from "../ticks";
import { ConfirmDialog } from "../components/Dialogs";
import DataGrid, { type Col } from "../components/DataGrid";
import { ProductTag, productWord } from "../components/Tags";
import { Empty, ErrorBox, Modal, NumBox, Seg, SideTag } from "../components/ui";

const STATUS: Record<string, string> = { NEW: "Waiting", ACTIVE: "Waiting", SENTTOEXCHANGE: "Fired, sent to exchange", CANCELLED: "Cancelled" };
const isOco = (r: Gtt) => num(r.stoplosstriggerprice) > 0 || String(r.gttType ?? "").toUpperCase() === "OCO";

export default function GttPage() {
  const app = useApp();
  const book = useBook();
  const shown = useShown();
  const q = createQuery(() => ({ queryKey: ["gtt"], queryFn: api.gtt, subscribed: shown(), enabled: app.loggedIn, refetchInterval: 5000, retry: false }));
  createEffect(() => { const e = q.error; if (e) untrack(() => app.fail(e)); });
  const [form, setForm] = createSignal<Gtt | "new" | null>(null);
  const [drop, setDrop] = createSignal<Gtt | null>(null);
  const rows = createMemo(() => q.data ?? []);
  const cols: Col<Gtt>[] = [
    { id: "side", head: "Side", size: 84, value: (r) => r.transactiontype, filter: "set", cell: (r) => <SideTag side={r().transactiontype} /> },
    { id: "product", head: "Product", size: 104, value: (r) => r.producttype, filter: "set", word: productWord, cell: (r) => <ProductTag p={r().producttype} /> },
    { id: "instrument", head: "Instrument", size: 220, value: (r) => niceName(r), cell: (r) => <span class="num font-medium">{niceName(r())} <span class="font-normal text-muted">{expiryShort(r()._expiry)}</span></span> },
    { id: "qty", head: "Qty", size: 80, align: "right", value: (r) => num(r.qty), cell: (r) => <>{num(r().qty)}</> },
    { id: "target", head: "Trigger / limit", size: 180, align: "right", value: (r) => num(r.triggerprice), cell: (r) => <>{inr(num(r().triggerprice))}<span class="text-muted">/ {inr(num(r().price))}</span></> },
    { id: "stop", head: "Stop loss / limit", size: 180, align: "right", value: (r) => num(r.stoplosstriggerprice), cell: (r) => <>{isOco(r()) ? <>{inr(num(r().stoplosstriggerprice))}<span class="text-muted">/ {inr(num(r().stoplossprice))}</span></> : <span class="text-muted">none</span>}</> },
    { id: "status", head: "Status", size: 160, value: (r) => STATUS[r.status] ?? r.status, filter: "set", cell: (r) => <span class="text-muted">{STATUS[r().status] ?? r().status}</span> },
    { id: "act", head: "Actions", size: 176, compact: 92, pin: true, align: "right", cell: (r) => (
      <>
        <button type="button" class="act act-edit" title="Modify rule" onClick={() => setForm(r())}><Pencil size={12} /><span class="lbl">Modify</span></button>
        <button type="button" class="act act-exit" title="Cancel rule" onClick={() => setDrop(r())}><X size={12} /><span class="lbl">Cancel</span></button>
      </>
    ) },
  ];

  const cancel = async (r: Gtt) => {
    try {
      await api.gttCancel({ id: String(r.id), symboltoken: r.symboltoken, exchange: r.exchange });
      app.good("GTT cancelled", r.tradingsymbol);
      qc.invalidateQueries({ queryKey: ["gtt"] });
    } catch (e) { app.fail(e); }
  };

  return (
    <div class="page flex h-full flex-col p-1.5">
      <section class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header class="pane-strip">
          <h2 class="pane-tab"><Target size={14} />GTT rules<span class="count quiet">{rows().length}</span></h2>
          <span class="flex min-w-0 items-center gap-1.5 truncate text-[12px] text-muted" title={isKite ? "Zerodha holds the rule and places a limit order when the price touches the trigger. Rules made in the Kite app appear here too." : "Angel's API documents promise GTT only for shares (NSE and BSE, Delivery or Margin). OCO orders you set in the Angel One app are not GTT rules and do not appear here."}>
            <Info size={13} class="shrink-0" />{isKite ? "Zerodha holds these rules, for up to a year" : "GTT works for shares; Angel One may refuse futures and options"}
          </span>
          <div class="flex-1" />
          <button class="btn-primary btn-sm" disabled={!app.loggedIn} onClick={() => setForm("new")}><Plus size={13} />New GTT</button>
        </header>
        <div class="min-h-0 flex-1 overflow-auto">
          <Show when={app.loggedIn} fallback={<Empty>Log in to see GTT rules.</Empty>}>
            <Show when={!q.isLoading} fallback={<Empty>Loading...</Empty>}>
              <Show when={!q.isError} fallback={<div class="p-4"><ErrorBox error={asError(q.error)} /></div>}>
                <DataGrid id="gtt" rows={rows()} cols={cols} rowId={(r) => String(r.id)} empty="No active GTT rules."
                  rowClass={(r) => (r.transactiontype === "BUY" ? "leg-buy" : "leg-sell")} />
              </Show>
            </Show>
          </Show>
        </div>
      </section>
      <Show when={form()} keyed>{(f) => <GttDialog rule={f === "new" ? null : f} positions={book.data?.positions ?? []} onClose={() => setForm(null)} />}</Show>
      <Show when={drop()} keyed>
        {(r) => <ConfirmDialog title="Cancel this GTT rule" action="Cancel the rule" onClose={() => setDrop(null)} onYes={() => cancel(r)}
          body={`${r.transactiontype === "BUY" ? "Buy" : "Sell"} ${num(r.qty)} ${r.tradingsymbol}\n\nAfter this, nothing is sent when the price touches its trigger.`} />}
      </Show>
    </div>
  );
}

function Field(props: { label: string; children: JSX.Element }) {
  return <label class="block min-w-0"><span class="label">{props.label}</span>{props.children}</label>;
}

type Target = { exchange: string; token: string; symbol: string; side: "BUY" | "SELL"; product: string; ltp: number; lot: number };

function GttDialog(props: { rule: Gtt | null; positions: Position[]; onClose: () => void }) {
  const app = useApp();
  const rule = props.rule;
  // intraday positions are left out: a GTT would not close them and would open a new position instead
  const open = createMemo(() => props.positions.filter((p) => p.open && p.product !== "INTRADAY"));
  const [source, setSource] = createSignal<"pos" | "search">(open().length ? "pos" : "search");
  const [key, setKey] = createSignal(open()[0]?.key ?? "");
  const [find, setFind] = createSignal("");
  const [inst, setInst] = createSignal<Instr | null>(null);
  const [side, setSide] = createSignal<"BUY" | "SELL">("BUY");
  const [shareProduct, setShareProduct] = createSignal("DELIVERY");
  const [oco, setOco] = createSignal(rule ? isOco(rule) : true);
  const start = (v: unknown) => (num(v) > 0 ? String(num(v)) : "");
  const [qty, setQty] = createSignal(start(rule?.qty));
  const [trig, setTrig] = createSignal(start(rule?.triggerprice));
  const [price, setPrice] = createSignal(start(rule?.price));
  const [slTrig, setSlTrig] = createSignal(start(rule?.stoplosstriggerprice));
  const [slPrice, setSlPrice] = createSignal(start(rule?.stoplossprice));
  const [review, setReview] = createSignal(false);
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const hits = createQuery(() => { const text = find(); return { queryKey: ["search", text], queryFn: () => api.search(text), enabled: !rule && source() === "search" && text.length >= 2 && !inst(), retry: false }; });

  const pos = () => open().find((p) => p.key === key());
  const target = createMemo<Target | null>(() => {
    if (rule) return { exchange: rule.exchange, token: rule.symboltoken, symbol: rule.tradingsymbol, side: rule.transactiontype, product: rule.producttype, ltp: 0, lot: rule._lot ?? 1 };
    if (source() === "pos") {
      const p = pos();
      return p ? { exchange: p.exchange, token: p.token, symbol: p.symbol, side: p.net > 0 ? "SELL" : "BUY", product: p.product, ltp: p.ltp, lot: p._lot ?? 1 } : null;
    }
    const i = inst();
    return i ? { exchange: i.exchange, token: i.token, symbol: i.symbol, side: side(), product: isDeriv(i.exchange) ? "CARRYFORWARD" : shareProduct(), ltp: 0, lot: i.lot } : null;
  });

  const watched = createMemo(() => (target() ? `${target()!.exchange}|${target()!.token}` : ""));
  createEffect(() => { if (watched()) untrack(() => want("gtt", [{ exchange: target()!.exchange, token: target()!.token }])); });
  const tick = useLtp(() => target()?.exchange, () => target()?.token);
  const ltp = () => tick() ?? target()?.ltp ?? 0;
  const units = () => qty() || (!rule && source() === "pos" && pos() ? String(Math.abs(pos()!.net)) : "");

  const body = () => {
    const t = target()!;
    return {
      id: rule ? String(rule.id) : undefined,
      exchange: t.exchange, symboltoken: t.token, tradingsymbol: t.symbol, transactiontype: t.side, producttype: t.product,
      qty: units(), triggerprice: trig(), price: price(), ltp: ltp(),
      ...(oco() ? { gttType: "OCO", stoplosstriggerprice: slTrig(), stoplossprice: slPrice() } : {}),
    };
  };
  const problem = () => {
    const t = target();
    return !t ? "Pick the instrument." : !(num(units()) >= 1) ? "Enter the quantity." : t.lot > 1 && num(units()) % t.lot !== 0 ? `Quantity must be a whole number of lots (${t.lot} units each).` : null;
  };
  const send = async () => {
    const t = target()!, n = units(), two = oco();
    setBusy(true); setErr(null);
    try {
      const d = rule ? await api.gttModify(body()) : await api.gttCreate(body());
      if (!d.warning) app.good(rule ? "GTT changed" : "GTT created", `${t.side} ${n} ${t.symbol}. ${two ? "Read back from ${brokerName}: it has a stop loss side." : `Read back from ${brokerName}.`}`);
      qc.invalidateQueries({ queryKey: ["gtt"] }); props.onClose();
    } catch (e) { setErr(asError(e)); setReview(false); } finally { setBusy(false); }
  };
  /** any change asks for another review */
  const again = <T,>(set: (v: T) => void) => (v: T) => { set(v); setReview(false); };

  return (
    <Modal title={rule ? `Modify GTT: ${rule.tradingsymbol}` : "New GTT rule"} onClose={props.onClose} width={520}>
      <form class="space-y-3" onSubmit={(e) => { e.preventDefault(); if (problem()) return; if (review()) send(); else setReview(true); }}>
        <Show when={!rule}>
          <Seg value={source()} onChange={(v) => { setSource(v); setQty(""); setReview(false); }} items={[{ id: "pos", label: "Protect an open position" }, { id: "search", label: "Any instrument" }]} />
          <Show when={source() === "pos"} fallback={
            <>
              <Field label="Instrument">
                <input class="input" value={inst() ? inst()!.symbol : find()} placeholder="Search, for example SBIN or NIFTY 26000 CE"
                  onInput={(e) => { setInst(null); setFind(e.currentTarget.value); setReview(false); }} /></Field>
              <Show when={!inst() && find().length >= 2}>
                <div class="max-h-[150px] overflow-y-auto rounded-md border border-line-strong bg-field">
                  <For each={(hits.data ?? []).slice(0, 15)}>{(i) => <button type="button" class="block w-full px-3 py-1 text-left text-[13px] hover:bg-hover" onClick={() => setInst(i)}>{i.symbol} <span class="text-xs text-muted">{i.exchange}</span></button>}</For>
                </div>
              </Show>
              <div class="grid grid-cols-2 gap-3">
                <div><span class="label">Order to send</span><Seg value={side()} onChange={again(setSide)} items={[{ id: "BUY", label: "Buy", tone: "buy" }, { id: "SELL", label: "Sell", tone: "sell" }]} /></div>
                <Show when={inst() && !isDeriv(inst()!.exchange)}><div><span class="label">Product</span><Seg value={shareProduct()} onChange={setShareProduct} items={[{ id: "DELIVERY", label: "Delivery" }, { id: "MARGIN", label: "Margin" }]} /></div></Show>
              </div>
            </>
          }>
            <Show when={open().length} fallback={<p class="text-[13px] text-muted">No Carry forward or Delivery position is open.</p>}>
              <Field label="Position (intraday ones cannot take a GTT)">
                <select class="input" value={key()} onChange={(e) => { setKey(e.currentTarget.value); setQty(""); setReview(false); }}>
                  <For each={open()}>{(p) => <option value={p.key} selected={p.key === key()}>{p.symbol} ({p.net > 0 ? "bought" : "sold"} {Math.abs(p.net)})</option>}</For>
                </select></Field>
            </Show>
          </Show>
          <Seg value={oco() ? 1 : 0} onChange={(v) => { setOco(v === 1); setReview(false); }} items={[{ id: 1, label: "Stop loss + target (OCO)" }, { id: 0, label: "One trigger price" }]} />
        </Show>
        <Show when={target()}><p class="text-[13px] text-ink2">{target()!.side} order on {target()!.symbol} ({PRODUCT[target()!.product] ?? target()!.product}). Price now: <span class="num text-bright">{ltp() ? inr(ltp()) : "-"}</span></p></Show>
        <Field label={`Quantity (units${target() && target()!.lot > 1 ? `, lot ${target()!.lot}` : ""})`}><NumBox value={units()} onChange={again(setQty)} step={target()?.lot || 1} min={target()?.lot || 1} /></Field>
        <div class="grid grid-cols-2 gap-3">
          <Field label={oco() ? "Target trigger" : "Trigger price"}><NumBox value={trig()} onChange={again(setTrig)} step={0.05} seed={ltp()} /></Field>
          <Field label={oco() ? "Target limit" : "Limit price"}><NumBox value={price()} onChange={again(setPrice)} step={0.05} seed={ltp()} /></Field>
          <Show when={oco()}>
            <Field label="Stop loss trigger"><NumBox value={slTrig()} onChange={again(setSlTrig)} step={0.05} seed={ltp()} /></Field>
            <Field label="Stop loss limit"><NumBox value={slPrice()} onChange={again(setSlPrice)} step={0.05} seed={ltp()} /></Field>
          </Show>
        </div>
        <Show when={review() && target()}>
          <p class="rounded-md border border-line-strong bg-field px-3 py-2 text-[13px] text-bright">
            {target()!.side} {units()} {target()!.symbol}: {oco() ? "target" : "send"} when the price touches {trig()} (limit {price()}){oco() ? `, or stop loss when it touches ${slTrig()} (limit ${slPrice()})` : ""}.
            {" "}Press again to send this to {brokerName}.
          </p>
        </Show>
        <Show when={problem() && target()}><p class="text-xs text-down">{problem()}</p></Show>
        <ErrorBox error={err()} />
        <div class="flex justify-end gap-2 pt-1">
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Back</button>
          <button type="submit" class="btn-primary" disabled={busy() || !!problem()}>{review() ? `Send to ${brokerName}` : "Review"}</button>
        </div>
      </form>
    </Modal>
  );
}
