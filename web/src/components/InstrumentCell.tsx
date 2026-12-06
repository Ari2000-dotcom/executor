import type { ReactNode } from "react";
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

/** One line: the name, then small grey details (expiry, exchange). Cut with an ellipsis, never pushing columns off screen. */
export function InstrumentCell({ row, sub, dim, maxW, lead }: { row: Parameters<typeof nameParts>[0]; sub: string; dim?: boolean; maxW: number; lead?: ReactNode }) {
  return (
    <div className="flex items-center gap-2" style={{ maxWidth: maxW }}>
      {lead}
      <div className="min-w-0 truncate"><Name row={row} dim={dim} /><span className="ml-2.5 text-xs text-muted">{sub}</span></div>
    </div>
  );
}
