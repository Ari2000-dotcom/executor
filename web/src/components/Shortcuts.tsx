import { useEffect, useState } from "react";
import { Modal } from "./ui";

const KEYS: [string, string][] = [
  ["1 to 7", "Trade, Desk, Orders, Positions, GTT, Account, Accounts"],
  ["/", "Find an instrument"],
  ["↑ ↓ Enter", "Choose from the search results"],
  ["H", "Hide or show money figures"],
  ["Esc", "Close what was opened last"],
  ["?", "This list"],
];

/** The keys the app answers to. Opened with ? or from the status bar. */
export default function Shortcuts() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if ([...document.querySelectorAll('[role="dialog"]')].some((d) => !d.closest(".screen.off"))) return;
      setOpen(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <>
      <button type="button" className="status-extra whitespace-nowrap hover:underline" onClick={() => setOpen(true)}>Keys ?</button>
      {open && (
        <Modal title="Keyboard keys" onClose={() => setOpen(false)} width={460}>
          <dl className="whitespace-normal text-[13px]">
            {KEYS.map(([k, what]) => (
              <div key={k} className="flex gap-3 border-b border-line py-1.5 last:border-0">
                <dt className="w-[96px] shrink-0"><kbd className="kbd">{k}</kbd></dt>
                <dd className="text-text">{what}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
    </>
  );
}
