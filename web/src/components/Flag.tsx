/** The app's one exclamation mark: a solid disc, red when something must be done, amber when it should be looked at. */
export default function Flag({ level = "danger", title, size = 15 }: { level?: "danger" | "warn" | "info"; title?: string; size?: number }) {
  return (
    <span className={`flag ${level}`} title={title} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} style={{ width: size, height: size }}>
      <svg viewBox="0 0 16 16" width={size} height={size}>
        <rect x="7" y="3.4" width="2" height="6" rx="1" />
        <circle cx="8" cy="11.9" r="1.2" />
      </svg>
    </span>
  );
}
