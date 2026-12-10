import { CircleCheck, X } from "lucide-react";
import { useApp } from "../store";
import Flag from "./Flag";

export default function Toasts() {
  const { toasts, dismiss } = useApp();
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex w-[420px] max-w-[94vw] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} role="alert" className={`toast pointer-events-auto panel border-l-4 p-3.5 shadow-pop ${t.good ? "!border-l-up" : "!border-l-down"}`}>
          <div className="flex items-start gap-2">
            {t.good ? <CircleCheck size={16} aria-hidden className="mt-px shrink-0 text-up" /> : <Flag size={16} />}
            <div className={`flex-1 text-[13px] font-semibold ${t.good ? "text-up" : "text-down"}`}>{t.title}</div>
            <button onClick={() => dismiss(t.id)} aria-label="Close" className="rounded px-1.5 text-xs text-muted hover:bg-hover"><X size={13} aria-hidden /></button>
          </div>
          <div className="mt-1 whitespace-pre-line text-[13px] text-text">{t.message}</div>
          {t.hint && <div className="mt-1 text-xs text-ink2">{t.hint}</div>}
          {t.broker && <div className="mt-1 text-[11px] text-muted">Angel One said: {t.broker}</div>}
        </div>
      ))}
    </div>
  );
}
