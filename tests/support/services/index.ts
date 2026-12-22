import { hosting } from "./hosting";
import { platforms } from "./platforms";
import type { StandIns } from "./stand-in";

export const standIns: StandIns = { ...hosting, ...platforms };
