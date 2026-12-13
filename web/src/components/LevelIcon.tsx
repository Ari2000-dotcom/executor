import CircleCheck from "lucide-solid/icons/circle-check";
import Info from "lucide-solid/icons/info";
import OctagonAlert from "lucide-solid/icons/octagon-alert";
import TriangleAlert from "lucide-solid/icons/triangle-alert";
import { Dynamic } from "solid-js/web";
import type { Level } from "../notify";

const LOOK = {
  error: [OctagonAlert, "text-down"],
  warn: [TriangleAlert, "text-warn-ink"],
  ok: [CircleCheck, "text-up"],
  info: [Info, "text-buy"],
} as const;

export default function LevelIcon(props: { level: Level; size?: number }) {
  return <Dynamic component={LOOK[props.level][0]} size={props.size ?? 15} class={`shrink-0 ${LOOK[props.level][1]}`} />;
}
