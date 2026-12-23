import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./time";

const runs = (process_: number) => {
  try {
    process.kill(process_, 0);
    return true;
  } catch {
    return false;
  }
};
// A test process ends without a goodbye, so each one takes away what the ones before it left.
for (const name of readdirSync(tmpdir())) {
  const owner = /^hirz.*\.(\d+)-\w{6}$/.exec(name)?.[1];
  if (owner && !runs(Number(owner))) rmSync(join(tmpdir(), name), { recursive: true, force: true });
}

/** A folder of its own that is gone soon after the test process ended. */
export const scratch = (name: string) =>
  mkdtempSync(join(tmpdir(), `${name.startsWith("hirz") ? name : `hirz-${name}`}.${process.pid}-`));
