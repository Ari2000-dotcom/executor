import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";

const KEY = "ex-private";

/** Blurs money figures for a shared screen or someone looking over your shoulder. Key H does the same. */
export default function PrivacySwitch() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === "on");
  useEffect(() => {
    document.documentElement.dataset.private = on ? "on" : "off";
    localStorage.setItem(KEY, on ? "on" : "off");
  }, [on]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "h" || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      setOn((x) => !x);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <button type="button" className="icon-btn" aria-pressed={on} aria-label="Hide money" title={`${on ? "Show" : "Hide"} money figures\nKey H`} onClick={() => setOn((x) => !x)}>
      {on ? <EyeOff size={15} aria-hidden className="text-warn-ink" /> : <Eye size={15} aria-hidden />}
    </button>
  );
}
