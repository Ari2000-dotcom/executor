import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, CircleCheck, Search, UserRound } from "lucide-react";
import { setAccount, type AccountRow } from "../api";

/** Which account the screens are showing. Searchable, so it still works with hundreds of accounts. */
export default function AccountSwitcher({ accounts, active }: { accounts: AccountRow[]; active: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const now = accounts.find((a) => a.id === active) ?? accounts.find((a) => a.id === "main") ?? accounts[0];
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);

  const words = q.trim().toLowerCase();
  const list = accounts.filter((a) => !words || `${a.label} ${a.client}`.toLowerCase().includes(words));
  const off = accounts.filter((a) => !a.loggedIn).length;
  const choose = (a?: AccountRow) => { if (!a) return; setOpen(false); if (a.id !== active) setAccount(a.id); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") setOpen(false);
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list.length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); choose(list[cursor]); }
  };

  return (
    <div className="relative flex items-center" ref={box}>
      <button type="button" className="top-chip" aria-haspopup="listbox" aria-expanded={open} title="Everything on every page is for this account"
        onClick={() => { setOpen((o) => !o); setQ(""); setCursor(0); }}>
        <UserRound size={14} aria-hidden className="text-buy" />
        <span className="max-w-[150px] truncate font-medium text-bright">{now?.label ?? "Account"}</span>
        {off > 0 && <span className="count warn" title={`${off} account${off > 1 ? "s" : ""} not logged in`}>{off}</span>}
        <ChevronDown size={14} aria-hidden className="text-muted" />
      </button>
      {open && (
        <div className="pop panel absolute right-0 top-full z-40 mt-1 w-[300px] overflow-hidden whitespace-normal !border-line-strong shadow-pop">
          <label className="flex h-[36px] items-center gap-2 border-b border-line-strong px-3">
            <Search size={14} aria-hidden className="text-muted" />
            <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setCursor(0); }} onKeyDown={key}
              placeholder="Search name or client code" aria-label="Search accounts" className="min-w-0 flex-1 bg-transparent text-[13px] text-bright outline-none placeholder:text-muted" />
          </label>
          <ul role="listbox" className="max-h-[320px] overflow-y-auto py-1">
            {!list.length && <li className="px-3 py-3 text-[13px] text-muted">No account matches.</li>}
            {list.map((a, i) => (
              <li key={a.id} role="option" aria-selected={a.id === active}>
                <button type="button" onMouseEnter={() => setCursor(i)} onClick={() => choose(a)}
                  className={`flex h-[40px] w-full items-center gap-2.5 px-3 text-left ${i === cursor ? "bg-active" : ""}`}>
                  {a.loggedIn ? <CircleCheck size={14} aria-label="Logged in" className="shrink-0 text-up" /> : <CircleAlert size={14} aria-label="Not logged in" className="shrink-0 text-warn-ink" />}
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block truncate text-[13px] font-medium text-bright">{a.label}</span>
                    <span className="block truncate text-[11px] text-muted">{a.client || "no client code"}{a.loggedIn ? "" : " · not logged in"}</span>
                  </span>
                  {a.id === active && <Check size={14} aria-hidden className="shrink-0 text-buy" />}
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-line-strong px-3 py-2 text-[12px] text-muted">{accounts.length} accounts · {accounts.length - off} logged in</div>
        </div>
      )}
    </div>
  );
}
