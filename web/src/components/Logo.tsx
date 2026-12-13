/** Executor's mark: three order lines, the middle one fired forward. */
export default function Logo(props: { size?: number }) {
  return (
    <svg width={props.size ?? 28} height={props.size ?? 28} viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="var(--focus)" />
      <path d="M7 8.5h10M7 19.5h10" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity="0.62" />
      <path d="M7 14h12.5M16.5 10.5 20.5 14l-4 3.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none" />
    </svg>
  );
}
