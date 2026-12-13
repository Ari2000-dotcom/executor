// Selling shares you hold: the CDSL authorisation Zerodha may ask for, and shares wanted in an auction.
import { createSignal, Show } from "solid-js";
import { api } from "../../api";
import { column, Table, useAsk } from "./common";
import type { Preset } from "./Order";

export default function KiteHoldings(props: { onAuction: (p: Preset) => void }) {
  const { busy, ask, Problem } = useAsk();
  const [url, setUrl] = createSignal("");
  const [auctions, setAuctions] = createSignal<any[]>([]);
  const authorise = () => ask(async () => { setUrl((await api.kite("POST", "/portfolio/holdings/authorise")).url); });
  const load = () => ask(async () => { setAuctions((await api.kite<any[]>("GET", "/portfolio/holdings/auctions")) ?? []); });
  load();
  return (
    <div class="space-y-3">
      <p class="max-w-[70ch] text-[13px] text-text">If selling a holding is refused because it needs authorisation, approve it once for the day with your CDSL PIN (until 5:30 PM), then send the sell order again.</p>
      <div class="flex items-center gap-3">
        <button type="button" class="btn-primary btn-sm" disabled={busy()} onClick={authorise}>Authorise holdings</button>
        <Show when={url()}><a class="link text-[13px]" href={url()} target="_blank" rel="noopener">Open the CDSL page</a></Show>
      </div>
      <Problem />
      <div class="sect">Auctions open for your holdings</div>
      <Table rows={auctions()} empty="No auction for anything you hold." cols={[column("Auction", "auction_number"), column("Symbol", "tradingsymbol"), column("Exchange", "exchange"), column("You hold", "quantity"), column("Last price", "last_price"),
        ["", (a) => <button type="button" class="act" onClick={() => props.onAuction({ symbol: a.tradingsymbol, exchange: a.exchange, quantity: String(a.quantity), auction: String(a.auction_number) })}>Sell in auction</button>]]} />
    </div>
  );
}
