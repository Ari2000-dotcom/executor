import { nameParts } from "../api";

/** BANKNIFTY 58100 PE: only the underlying is emphasised; the strike and the option type stay regular weight. */
export function Name({ row, dim }: { row: Parameters<typeof nameParts>[0]; dim?: boolean }) {
  const n = nameParts(row);
  return (
    <>
      <span className={dim ? "text-ink2" : "text-bright"} style={{ fontWeight: 600 }}>{n.under}</span>
      {n.strike && <span className="ml-1.5 text-text" style={{ fontWeight: 400 }}>{n.strike}</span>}
      {n.kind && <span className="ml-1.5 text-ink2" style={{ fontWeight: 400 }}>{n.kind}</span>}
    </>
  );
}

/** Name and details of an instrument. The details are cut with an ellipsis rather than pushing columns off the screen. */
export function InstrumentCell({ row, sub, roomy, dim, maxW }: { row: Parameters<typeof nameParts>[0]; sub: string; roomy: boolean; dim?: boolean; maxW: number }) {
  return roomy ? (
    <div style={{ maxWidth: maxW }}>
      <div className="truncate"><Name row={row} dim={dim} /></div>
      <div className="truncate text-xs text-muted">{sub}</div>
    </div>
  ) : (
    <div className="truncate" style={{ maxWidth: maxW }}>
      <Name row={row} dim={dim} /><span className="ml-2.5 text-xs text-muted">{sub}</span>
    </div>
  );
}
