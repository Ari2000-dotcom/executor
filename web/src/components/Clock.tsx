import { createSignal, onCleanup } from "solid-js";

const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** Exchange time (India), whatever the time zone of this computer. */
export default function Clock() {
  const [now, setNow] = createSignal(new Date());
  const t = setInterval(() => setNow(new Date()), 1000);
  onCleanup(() => clearInterval(t));
  return <span class="border-l border-line pl-4 text-ink2">{fmt.format(now())} IST</span>;
}
