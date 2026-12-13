/** The app's one exclamation mark: a solid disc, red when something must be done, amber when it should be looked at. */
export default function Flag(props: { level?: "danger" | "warn" | "info"; title?: string; size?: number }) {
  const size = () => props.size ?? 15;
  return (
    <span class={`flag ${props.level ?? "danger"}`} title={props.title} role={props.title ? "img" : undefined} aria-label={props.title} aria-hidden={props.title ? undefined : "true"} style={{ width: `${size()}px`, height: `${size()}px` }}>
      <svg viewBox="0 0 16 16" width={size()} height={size()}>
        <rect x="7" y="3.4" width="2" height="6" rx="1" />
        <circle cx="8" cy="11.9" r="1.2" />
      </svg>
    </span>
  );
}
