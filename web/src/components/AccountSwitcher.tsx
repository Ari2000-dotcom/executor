import { createMemo, createSignal, For, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleAlert from "lucide-solid/icons/circle-alert";
import CircleCheck from "lucide-solid/icons/circle-check";
import Search from "lucide-solid/icons/search";
import UserRound from "lucide-solid/icons/user-round";
import { setAccount, type AccountRow } from "../api";
import { useOutside } from "../overlay";
import { focusMe } from "../ext";

/** Which account the screens are showing. Searchable, so it still works with hundreds of accounts. */
export default function AccountSwitcher(props: { accounts: AccountRow[]; active: string }) {
  const [open, setOpen] = createSignal(false);
  const [q, setQ] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  let box!: HTMLDivElement;
  const now = () => props.accounts.find((a) => a.id === props.active) ?? props.accounts.find((a) => a.id === "main") ?? props.accounts[0];
  useOutside(open, () => [box], () => setOpen(false));

  const list = createMemo(() => { const words = q().trim().toLowerCase(); return props.accounts.filter((a) => !words || `${a.label} ${a.client}`.toLowerCase().includes(words)); });
  const off = () => props.accounts.filter((a) => !a.loggedIn).length;
  const choose = (a?: AccountRow) => { if (!a) return; setOpen(false); if (a.id !== props.active) setAccount(a.id); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") setOpen(false);
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, list().length - 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { e.preventDefault(); choose(list()[cursor()]); }
  };

  return (
    <div class="relative flex items-center" ref={box}>
      <button type="button" class="top-chip" aria-haspopup="listbox" aria-expanded={open()} title="Everything on every page is for this account"
        onClick={() => { setOpen((o) => !o); setQ(""); setCursor(0); }}>
        <UserRound size={14} class="text-buy" />
        <span class="max-w-[150px] truncate font-medium text-bright">{now()?.label ?? "Account"}</span>
        <Show when={off() > 0}><span class="count warn" title={`${off()} account${off() > 1 ? "s" : ""} not logged in`}>{off()}</span></Show>
        <ChevronDown size={14} class="text-muted" />
      </button>
      <Show when={open()}>
        <div class="pop panel absolute right-0 top-full z-40 mt-1 w-[300px] overflow-hidden whitespace-normal !border-line-strong shadow-pop">
          <label class="flex h-[36px] items-center gap-2 border-b border-line-strong px-3">
            <Search size={14} class="text-muted" />
            <input ref={focusMe} value={q()} onInput={(e) => { setQ(e.currentTarget.value); setCursor(0); }} onKeyDown={key}
              placeholder="Search name or client code" aria-label="Search accounts" class="min-w-0 flex-1 bg-transparent text-[13px] text-bright outline-none placeholder:text-muted" />
          </label>
          <ul role="listbox" class="max-h-[320px] overflow-y-auto py-1">
            <Show when={!list().length}><li class="px-3 py-3 text-[13px] text-muted">No account matches.</li></Show>
            <For each={list()}>
              {(a, i) => (
                <li role="option" aria-selected={a.id === props.active}>
                  <button type="button" onMouseEnter={() => setCursor(i())} onClick={() => choose(a)}
                    class={`flex h-[40px] w-full items-center gap-2.5 px-3 text-left ${i() === cursor() ? "bg-active" : ""}`}>
                    {a.loggedIn ? <CircleCheck size={14} aria-label="Logged in" class="shrink-0 text-up" /> : <CircleAlert size={14} aria-label="Not logged in" class="shrink-0 text-warn-ink" />}
                    <span class="min-w-0 flex-1 leading-tight">
                      <span class="block truncate text-[13px] font-medium text-bright">{a.label}</span>
                      <span class="block truncate text-[11px] text-muted">{a.client || "no client code"}{a.loggedIn ? "" : " · not logged in"}</span>
                    </span>
                    <Show when={a.id === props.active}><Check size={14} class="shrink-0 text-buy" /></Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
          <div class="border-t border-line-strong px-3 py-2 text-[12px] text-muted">{props.accounts.length} accounts · {props.accounts.length - off()} logged in</div>
        </div>
      </Show>
    </div>
  );
}
