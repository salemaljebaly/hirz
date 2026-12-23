import { readRule } from "@hirz/tunnel";
import { usage } from "./output";

/** What `--allow` says. */
export const rulesOf = (texts: string[]) =>
  texts
    .flatMap((text) => text.split(","))
    .filter((text) => text.trim())
    .map((text) => {
      try {
        return readRule(text);
      } catch (error) {
        throw usage((error as Error).message);
      }
    });
/** Runs until it is told to stop, or until it cannot go on. */
export const untilStopped = (stop: () => unknown, done: Promise<unknown> = new Promise(() => {})) =>
  new Promise<void>((end, fail) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => Promise.resolve(stop()).then(() => end()));
    done.catch(fail);
  });

export function portOf(text: string | undefined, usual: number) {
  const port = Number(text ?? usual);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw usage("A port is a number up to 65535.");
  return port;
}
