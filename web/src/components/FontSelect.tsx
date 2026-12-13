// One line for a font choice, however many fonts there are. Each name is written in its own font.
import { createEffect, createSignal, For, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { useOutside } from "../overlay";

type Props = {
  title: string;
  value: string;
  options: readonly (readonly [string, string])[];
  /** the data- attribute that turns an id into its font */
  attr: "data-font" | "data-digits";
  sample: string;
  onPick: (id: string) => void;
};

export default function FontSelect(props: Props) {
  const [open, setOpen] = createSignal(false);
  let box!: HTMLDivElement;
  const family = () => (props.attr === "data-font" ? "var(--font-ui)" : "var(--font-num)");
  const face = (id: string) => (props.attr === "data-font" ? { "data-font": id } : { "data-digits": id });

  useOutside(open, () => [box], () => setOpen(false));
  createEffect(() => {
    if (!open()) return;
    queueMicrotask(() => {
      box.querySelector('[role="listbox"]')?.scrollIntoView({ block: "nearest" });
      box.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    });
  });

  const shut = () => { setOpen(false); box.querySelector<HTMLElement>(".font-pick")?.focus(); };
  const keys = (e: KeyboardEvent) => {
    if (!open()) return;
    // Escape shuts the list only, not the whole Appearance panel
    if (e.key === "Escape") { e.stopImmediatePropagation(); e.stopPropagation(); shut(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const rows = [...box.querySelectorAll<HTMLElement>('[role="option"]')];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    }
  };
  const label = () => props.options.find(([id]) => id === props.value)?.[1] ?? props.value;

  return (
    <section>
      <h3 class="label">{props.title}</h3>
      {/* bound to the element itself, so Escape is caught before the window hears it */}
      <div class="relative" ref={box} on:keydown={keys}>
        <button type="button" class="font-pick" aria-haspopup="listbox" aria-expanded={open()} aria-label={`${props.title}: ${label()}`} onClick={() => setOpen((o) => !o)}>
          <span {...face(props.value)} class="flex min-w-0 flex-1 items-baseline gap-2.5" style={{ "font-family": family() }}>
            <span class="truncate text-[13px] font-medium text-bright">{label()}</span>
            <span class="truncate text-[12px] text-muted">{props.sample}</span>
          </span>
          <ChevronDown size={14} class={`shrink-0 text-muted transition-transform ${open() ? "rotate-180" : ""}`} />
        </button>
        <Show when={open()}>
          <ul role="listbox" aria-label={props.title} class="pop panel font-list">
            <For each={props.options}>
              {([id, name]) => (
                <li>
                  <button type="button" role="option" aria-selected={id === props.value} onClick={() => { props.onPick(id); shut(); }}>
                    <span {...face(id)} class="flex min-w-0 flex-1 items-baseline gap-2.5" style={{ "font-family": family() }}>
                      <span class="w-[116px] shrink-0 truncate text-[13px] text-bright">{name}</span>
                      <span class="truncate text-[12px] text-muted">{props.sample}</span>
                    </span>
                    <Show when={id === props.value}><Check size={13} class="shrink-0 text-buy" /></Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </section>
  );
}
