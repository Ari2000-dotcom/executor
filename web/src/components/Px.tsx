import { useEffect, useRef, useState } from "react";
import { inr } from "../api";

/** A price. For a moment after it ticks, the digits take the colour of the move (green up, red down). */
export function Px({ value, className = "" }: { value?: number; className?: string }) {
  const prev = useRef<number | undefined>(undefined);
  const [dir, setDir] = useState(0);
  useEffect(() => {
    if (value !== undefined && prev.current !== undefined && value !== prev.current) {
      setDir(Math.sign(value - prev.current));
      const t = setTimeout(() => setDir(0), 700);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return <span key={dir ? String(value) : "x"} className={`num ${dir > 0 ? "tick-up" : dir < 0 ? "tick-down" : ""} ${className}`}>{value ? inr(value) : "-"}</span>;
}
