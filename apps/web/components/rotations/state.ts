import type { Answer, contract, RotationState } from "@hirz/contracts";
import type { Tone } from "@/components/ui/parts";

export type Rotation = Answer<typeof contract.rotations.list>["items"][number];
const tones: Record<RotationState, Tone> = {
  asked: "warn",
  new: "neutral",
  ready: "good",
  rotating: "info",
  overlap: "good",
  failing: "bad",
  paused: "neutral",
};
export const toneOf = (state: RotationState) => tones[state];
export const moves = ({ state }: Rotation) => state === "new" || state === "rotating";
