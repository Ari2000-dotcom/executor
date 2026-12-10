import { CircleCheck, Info, OctagonAlert, TriangleAlert } from "lucide-react";
import type { Level } from "../notify";

const LOOK = {
  error: [OctagonAlert, "text-down"],
  warn: [TriangleAlert, "text-warn-ink"],
  ok: [CircleCheck, "text-up"],
  info: [Info, "text-buy"],
} as const;

export default function LevelIcon({ level, size = 15 }: { level: Level; size?: number }) {
  const [Icon, tone] = LOOK[level];
  return <Icon size={size} aria-hidden className={`shrink-0 ${tone}`} />;
}
