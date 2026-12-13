// Small helpers the Solid screens share.
import { createMemo, createSignal, For, onCleanup, type Accessor, type JSX } from "solid-js";

/** A value kept outside Solid (with its own subscribe) read as a signal. */
export function fromStore<T>(subscribe: (f: () => void) => () => unknown, get: () => T): Accessor<T> {
  const [value, setValue] = createSignal(get());
  const stop = subscribe(() => setValue(() => get()));
  setValue(() => get());
  onCleanup(() => { stop(); });
  return value;
}

/** A list matched by a key, so a row that changes is updated where it stands instead of being built again. */
export function Keyed<T>(props: { each: readonly T[]; by: (item: T) => string; children: (item: Accessor<T>, key: string) => JSX.Element; fallback?: JSX.Element }) {
  const map = createMemo(() => new Map(props.each.map((x) => [props.by(x), x])));
  return (
    <For each={[...map().keys()]} fallback={props.fallback}>
      {(key) => {
        const item = createMemo<T>((before) => map().get(key) ?? (before as T), map().get(key)!);
        return props.children(item, key);
      }}
    </For>
  );
}

/** The autofocus attribute is not honoured for what is added later, so focus is given by hand. */
export const focusMe = (el: HTMLElement) => queueMicrotask(() => el.focus());

/** For boxes that take only some characters: what was refused is taken out of the box again. */
export const typed = (el: HTMLInputElement, value: string) => { if (el.value !== value) el.value = value; return value; };

declare module "solid-js" {
  namespace JSX {
    interface ExplicitProperties { indeterminate: boolean }
  }
}
