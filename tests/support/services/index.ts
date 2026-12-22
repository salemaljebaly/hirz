import { builders } from "./builders";
import { clouds } from "./clouds";
import { hosting } from "./hosting";
import { platforms } from "./platforms";
import type { StandIns } from "./stand-in";
import { tools } from "./tools";

export const standIns: StandIns = { ...hosting, ...platforms, ...builders, ...clouds, ...tools };
