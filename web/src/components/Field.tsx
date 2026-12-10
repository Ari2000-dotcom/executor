import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff, type LucideIcon } from "lucide-react";

/** One entry box: name above, a symbol inside, room for a short hint below. Secrets can be peeked at while typing. */
export default function Field({ label, icon: Icon, hint, optional, secret, mono, className = "", ...input }: {
  label: string; icon?: LucideIcon; hint?: ReactNode; optional?: boolean; secret?: boolean; mono?: boolean;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[12px] font-medium text-text">{label}</label>
        {optional && <span className="text-[11px] text-muted">Optional</span>}
      </div>
      <div className="field">
        {Icon && <Icon size={15} aria-hidden />}
        <input id={id} autoComplete="off" spellCheck={false} className={mono ? "num" : ""} {...input} type={secret ? (shown ? "text" : "password") : input.type ?? "text"} />
        {secret && (
          <button type="button" tabIndex={-1} aria-label={shown ? "Hide" : "Show"} title={shown ? "Hide" : "Show what you typed"} onClick={() => setShown((s) => !s)}>
            {shown ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
          </button>
        )}
      </div>
      {hint && <p className="mt-1 text-[11px] leading-snug text-muted">{hint}</p>}
    </div>
  );
}

/** A named group of fields inside a form. */
export function FieldGroup({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="border-t border-line pt-3 first:border-0 first:pt-0">
      <legend className="sr-only">{title}</legend>
      <div className="mb-2.5 text-[13px] font-semibold text-bright" title={note}>{title}</div>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}
