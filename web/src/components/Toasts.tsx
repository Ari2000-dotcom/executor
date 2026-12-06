import { useApp } from "../store";

export default function Toasts() {
  const { toasts, dismiss } = useApp();
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[420px] max-w-[94vw] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} role="alert" className={`pop pointer-events-auto rounded-[10px] border bg-panel p-3.5 shadow-2xl ${t.good ? "border-up/50" : "border-down/60"}`}>
          <div className="flex items-start gap-2">
            <div className={`flex-1 text-[14px] ${t.good ? "text-up" : "text-down"}`}>{t.title}</div>
            <button onClick={() => dismiss(t.id)} aria-label="Close" className="rounded px-1.5 text-xs text-muted hover:bg-panel2">✕</button>
          </div>
          <div className="mt-1 whitespace-pre-line text-[13px] text-text">{t.message}</div>
          {t.hint && <div className="mt-1 text-xs text-ink2">{t.hint}</div>}
          {t.broker && <div className="mt-1 text-[11px] text-muted">Angel One said: {t.broker}</div>}
        </div>
      ))}
    </div>
  );
}
