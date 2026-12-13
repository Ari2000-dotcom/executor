import { createSignal, For, onCleanup, Show } from "solid-js";
import { Modal } from "./ui";
import { isKite, isKotak } from "../api";

const KEYS: [string, string][] = [
  isKotak ? ["1 to 8", "Executor, Trade, Desk, Orders, Positions, Account, Accounts, Screener"] : ["1 to 9", "Executor, Trade, Desk, Orders, Positions, GTT, Account, Accounts, Screener"],
  ...(isKotak ? ([["7", "Kotak (Kotak Neo extras)"]] as [string, string][]) : []),
  ...(isKite ? ([["8", "Kite (Zerodha extras)"]] as [string, string][]) : []),
  ["F1 or +", "Buy order window"],
  ["F2 or -", "Sell order window"],
  ["F3", "Basket window: several orders, margin checked"],
  ["Ctrl+Enter", "Send the basket, in the basket window"],
  ["/", "Find an instrument"],
  ["↑ ↓ Enter", "Choose from the search results"],
  ["H", "Hide or show money figures"],
  ["Esc", "Close what was opened last"],
  ["?", "This list"],
];

/** The keys the app answers to. Opened with ? or from the status bar. */
export default function Shortcuts() {
  const [open, setOpen] = createSignal(false);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "?" || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
    if ([...document.querySelectorAll('[role="dialog"]')].some((d) => !d.closest(".screen.off"))) return;
    setOpen(true);
  };
  window.addEventListener("keydown", key);
  onCleanup(() => window.removeEventListener("keydown", key));
  return (
    <>
      <button type="button" class="status-extra whitespace-nowrap hover:underline" onClick={() => setOpen(true)}>Keys ?</button>
      <Show when={open()}>
        <Modal title="Keyboard keys" onClose={() => setOpen(false)} width={460}>
          <dl class="whitespace-normal text-[13px]">
            <For each={KEYS}>
              {([k, what]) => (
                <div class="flex gap-3 border-b border-line py-1.5 last:border-0">
                  <dt class="w-[96px] shrink-0"><kbd class="kbd">{k}</kbd></dt>
                  <dd class="text-text">{what}</dd>
                </div>
              )}
            </For>
          </dl>
        </Modal>
      </Show>
    </>
  );
}
