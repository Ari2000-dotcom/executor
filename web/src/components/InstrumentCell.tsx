/** Name and details of an instrument. The details are cut with an ellipsis rather than pushing columns off the screen. */
export function InstrumentCell({ name, sub, roomy, dim, maxW }: { name: string; sub: string; roomy: boolean; dim?: boolean; maxW: number }) {
  const nameCls = dim ? "text-ink2" : "text-bright";
  return roomy ? (
    <div style={{ maxWidth: maxW }}>
      <div className={`truncate ${nameCls}`} style={{ fontWeight: 500 }}>{name}</div>
      <div className="truncate text-xs text-muted">{sub}</div>
    </div>
  ) : (
    <div className="truncate" style={{ maxWidth: maxW }}>
      <span className={nameCls} style={{ fontWeight: 500 }}>{name}</span><span className="ml-2.5 text-xs text-muted">{sub}</span>
    </div>
  );
}
