import { createSignal, For, Show } from "solid-js";
import ArrowRight from "lucide-solid/icons/arrow-right";
import ShieldCheck from "lucide-solid/icons/shield-check";
import Flag from "./Flag";
import { Code } from "./InstrumentCell";
import type { Issue } from "../api";
import { useEscape, useOutside } from "../overlay";

const LOOK = { danger: "need action", warn: "to review", info: "to note" } as const;

/** The checker's findings as one small button on the top bar. Choosing a finding takes you to its row. */
export default function Alerts(props: { issues: Issue[]; onShow: (i: Issue) => void }) {
  const [open, setOpen] = createSignal(false);
  let box!: HTMLDivElement;
  useOutside(open, () => [box], () => setOpen(false));
  useEscape(() => setOpen(false), open);

  const count = (level: Issue["level"]) => props.issues.filter((i) => i.level === level).length;
  const tip = () => (props.issues.length
    ? `${(["danger", "warn", "info"] as const).filter(count).map((l) => `${count(l)} ${LOOK[l]}`).join(" · ")}\n${props.issues.slice(0, 4).map((i) => `${i.symbol}: ${i.title}`).join("\n")}\nClick to see where`
    : "Stop losses match your positions");

  return (
    <div class="relative flex items-center" ref={box}>
      <button type="button" class={`top-chip ${count("danger") ? "alarm" : ""}`} title={tip()} data-notip={open() ? "" : undefined} aria-label="Alerts" aria-expanded={open()} onClick={() => props.issues.length && setOpen((o) => !o)}>
        <Show when={props.issues.length} fallback={<ShieldCheck size={15} class="text-up" />}>
          {count("danger") > 0 && <span class="state text-down"><Flag /><b class="num">{count("danger")}</b></span>}
          {count("warn") > 0 && <span class="state text-warn-ink"><Flag level="warn" /><b class="num">{count("warn")}</b></span>}
          {!count("danger") && !count("warn") && <Flag level="info" />}
        </Show>
      </button>
      <Show when={open()}>
        <div class="pop panel absolute right-0 top-full z-40 mt-1 w-[420px] max-w-[92vw] overflow-hidden whitespace-normal !border-line-strong shadow-pop">
          <ul class="max-h-[60vh] overflow-y-auto">
            <For each={props.issues}>
              {(i) => (
                <li class="border-b border-line last:border-0">
                  <button type="button" class="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-hover" onClick={() => { setOpen(false); props.onShow(i); }}>
                    <span class="mt-0.5 flex"><Flag level={i.level} /></span>
                    <span class="min-w-0 flex-1">
                      <span class="block text-[13px] font-semibold text-bright">{i.title}</span>
                      <span class="my-0.5 flex items-baseline gap-2 text-[12px]"><Code symbol={i.symbol} /></span>
                      <span class="block text-[12px] leading-snug text-muted">{i.detail}</span>
                    </span>
                    <span class="state shrink-0 text-[12px] font-medium text-buy">Show<ArrowRight size={13} /></span>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </div>
  );
}
