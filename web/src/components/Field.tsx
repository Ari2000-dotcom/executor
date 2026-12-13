import { createSignal, createUniqueId, Show, splitProps, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import Eye from "lucide-solid/icons/eye";
import EyeOff from "lucide-solid/icons/eye-off";
import type { LucideIcon } from "lucide-solid";
import { focusMe, typed } from "../ext";

type Props = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "autofocus"> & {
  label: string; icon?: LucideIcon; hint?: JSX.Element; optional?: boolean; secret?: boolean; mono?: boolean;
  value: string; onChange: (v: string) => void; autoFocus?: boolean;
};

/** One entry box: name above, a symbol inside, room for a short hint below. Secrets can be peeked at while typing. */
export default function Field(props: Props) {
  const [mine, input] = splitProps(props, ["label", "icon", "hint", "optional", "secret", "mono", "class", "value", "onChange", "autoFocus", "type"]);
  const id = createUniqueId();
  const [shown, setShown] = createSignal(false);
  return (
    <div class={`min-w-0 ${mine.class ?? ""}`}>
      <div class="mb-1.5 flex items-baseline justify-between gap-2">
        <label for={id} class="text-[12px] font-medium text-text">{mine.label}</label>
        {mine.optional && <span class="text-[11px] text-muted">Optional</span>}
      </div>
      <div class="field">
        <Show when={mine.icon}><Dynamic component={mine.icon} size={15} /></Show>
        <input id={id} ref={(el) => { if (mine.autoFocus) focusMe(el); }} autocomplete="off" spellcheck={false} class={mine.mono ? "num" : ""} {...input}
          type={mine.secret ? (shown() ? "text" : "password") : mine.type ?? "text"} value={mine.value}
          onInput={(e) => { mine.onChange(e.currentTarget.value); typed(e.currentTarget, mine.value); }} />
        <Show when={mine.secret}>
          <button type="button" tabindex={-1} aria-label={shown() ? "Hide" : "Show"} title={shown() ? "Hide" : "Show what you typed"} onClick={() => setShown((s) => !s)}>
            {shown() ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </Show>
      </div>
      {mine.hint && <p class="mt-1 text-[11px] leading-snug text-muted">{mine.hint}</p>}
    </div>
  );
}

/** A named group of fields inside a form. */
export function FieldGroup(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <fieldset class="border-t border-line pt-3 first:border-0 first:pt-0">
      <legend class="sr-only">{props.title}</legend>
      <div class="mb-2.5 text-[13px] font-semibold text-bright" title={props.note}>{props.title}</div>
      <div class="grid gap-3 sm:grid-cols-2">{props.children}</div>
    </fieldset>
  );
}
