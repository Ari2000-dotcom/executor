/** Executor's mark: three order lines, the middle one fired forward. */
export default function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden>
      <rect width="28" height="28" rx="7" fill="var(--focus)" />
      <path d="M7 8.5h10M7 19.5h10" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" opacity="0.62" />
      <path d="M7 14h12.5M16.5 10.5 20.5 14l-4 3.5" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}
