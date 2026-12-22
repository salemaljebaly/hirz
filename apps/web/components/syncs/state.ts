import type { Tone } from "@/components/ui/parts";
import type { Sync } from "./fields";

const tones: Partial<Record<Sync["state"], Tone>> = {
  new: "brand",
  waiting: "info",
  running: "info",
  "in-step": "good",
  "changed-there": "warn",
  asks: "warn",
  limited: "warn",
};
/** Everything that is not on its way or in order needs somebody. */
export const toneOf = (state: Sync["state"]): Tone => tones[state] ?? "bad";
/** Something is about to change by itself, so the page looks more often. */
export const moves = ({ state, paused, removing }: Sync) =>
  removing || (!paused && ["waiting", "running"].includes(state));
