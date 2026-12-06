import { useEffect, useRef, useState } from "react";
import { inr } from "../api";

/** A price that flashes green when it ticks up and red when it ticks down. */
export function Px({ value, className = "" }: { value?: number; className?: string }) {
  const prev = useRef<number | undefined>(undefined);
  const [dir, setDir] = useState(0);
  useEffect(() => {
    if (value !== undefined && prev.current !== undefined && value !== prev.current) {
      setDir(Math.sign(value - prev.current));
      const t = setTimeout(() => setDir(0), 500);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return <span key={dir ? String(value) : "x"} className={`num rounded-[3px] px-1 ${dir > 0 ? "flash-up" : dir < 0 ? "flash-down" : ""} ${className}`}>{value ? inr(value) : "-"}</span>;
}
