// One line for a font choice, however many fonts there are. Each name is written in its own font.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";

type Props = {
  title: string;
  value: string;
  options: readonly (readonly [string, string])[];
  /** the data- attribute that turns an id into its font */
  attr: "data-font" | "data-digits";
  sample: string;
  onPick: (id: string) => void;
};

export default function FontSelect({ title, value, options, attr, sample, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const family = attr === "data-font" ? "var(--font-ui)" : "var(--font-num)";
  const face = (id: string) => ({ [attr]: id });

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector('[role="listbox"]')?.scrollIntoView({ block: "nearest" });
    box.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);

  const shut = () => { setOpen(false); box.current?.querySelector<HTMLElement>(".font-pick")?.focus(); };
  const keys = (e: KeyboardEvent) => {
    if (!open) return;
    // Escape shuts the list only, not the whole Appearance panel
    if (e.key === "Escape") { e.stopPropagation(); shut(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const rows = [...box.current!.querySelectorAll<HTMLElement>('[role="option"]')];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    }
  };
  const label = options.find(([id]) => id === value)?.[1] ?? value;

  return (
    <section>
      <h3 className="label">{title}</h3>
      <div className="relative" ref={box} onKeyDown={keys}>
        <button type="button" className="font-pick" aria-haspopup="listbox" aria-expanded={open} aria-label={`${title}: ${label}`} onClick={() => setOpen((o) => !o)}>
          <span {...face(value)} className="flex min-w-0 flex-1 items-baseline gap-2.5" style={{ fontFamily: family }}>
            <span className="truncate text-[13px] font-medium text-bright">{label}</span>
            <span className="truncate text-[12px] text-muted">{sample}</span>
          </span>
          <ChevronDown size={14} aria-hidden className={`shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <ul role="listbox" aria-label={title} className="pop panel font-list">
            {options.map(([id, name]) => (
              <li key={id}>
                <button type="button" role="option" aria-selected={id === value} onClick={() => { onPick(id); shut(); }}>
                  <span {...face(id)} className="flex min-w-0 flex-1 items-baseline gap-2.5" style={{ fontFamily: family }}>
                    <span className="w-[116px] shrink-0 truncate text-[13px] text-bright">{name}</span>
                    <span className="truncate text-[12px] text-muted">{sample}</span>
                  </span>
                  {id === value && <Check size={13} aria-hidden className="shrink-0 text-buy" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
