import type { AccountSettings, Frame } from "@hirz/contracts";
import { ProviderError } from "@hirz/providers";
import { openScreen, type ScreenInput, type ScreenLogin, type ScreenSaid, tryScreen } from "@hirz/screen";
import type { Road } from "./doors";
import type { Opened } from "./open";

/** In an installation everything lies in one folder, as JavaScript. */
const file = new URL(import.meta.url.endsWith(".ts") ? "../../screen.ts" : "./screen.js", import.meta.url);
const title = "Windows";
type Failed = Extract<ScreenSaid, { failed: unknown }>["failed"];
const problemOf = ({ code, why }: Failed) =>
  new ProviderError(
    title,
    code === "denied" ? 401 : code === "away" ? 0 : 400,
    code,
    {
      denied: "Windows does not accept the user or the password.",
      unproven: `The server could not prove that it is the right one, so it did not get the password: ${why}`,
      negotiation: `Windows refused: ${why}`,
      redirected: why,
      protocol: `The screen of the server cannot be shown: ${why}`,
      away: `Windows cannot be reached: ${why}`,
    }[code],
  );
const screenKinds = ["windows", "windows-ad"] as const;
export const isScreen = (opened: Opened): opened is Opened<(typeof screenKinds)[number]> =>
  screenKinds.some((kind) => kind === opened.kind);

function loginOf({ settings }: Opened<(typeof screenKinds)[number]>): Omit<ScreenLogin, "width" | "height"> {
  const { host, username, password } = settings as AccountSettings<"windows"> & { username: string; password: string };
  // People write CORP\lina as well, for an account of the machine itself .\lina.
  const [, before, name = username] = /^([^\\]*)\\(.+)$/.exec(username) ?? [];
  const domain = before ?? ("domain" in settings ? (settings.domain as string) : undefined);
  // app@corp.example.com already says which domain.
  const own = domain && domain !== "." && !name.includes("@");
  return { host, username: name, password, ...(own && { domain }) };
}

export async function tryWindows(opened: Opened<(typeof screenKinds)[number]>, { reach }: Road) {
  const at = await reach(opened.settings.host, opened.settings.port);
  const failed = await tryScreen(file, at, { ...loginOf(opened), width: 1024, height: 768 });
  if (failed) throw problemOf(failed);
}

const between = (value: number, least: number, most: number) =>
  Math.min(most, Math.max(least, Math.trunc(value) || least));
/** Widths are a multiple of four, because servers round them down to one themselves. */
export const screenSize = (width: unknown, height: unknown) => ({
  ...{ width: between(Number(width), 640, 2560) & ~3, height: between(Number(height), 480, 1600) },
});
type Near = {
  ready(size: { width: number; height: number }): unknown;
  /** Four numbers of two bytes, left, top, width and height, and then a PNG. */
  picture(bytes: Uint8Array): unknown;
  over(problem?: string): unknown;
};
/** A screen of a session. What is on it and what somebody does there is recorded. */
export async function screenOf(
  opened: Opened<(typeof screenKinds)[number]>,
  { reach }: Road,
  size: { width: number; height: number },
  track: (kind: Frame["kind"], data: string | Uint8Array) => unknown,
  near: Near,
) {
  const at = await reach(opened.settings.host, opened.settings.port);
  const screen = openScreen(file, at, { ...loginOf(opened), ...size }, (said) => {
    if ("ready" in said) {
      void track("size", `${said.ready.width}x${said.ready.height}`);
      near.ready(said.ready);
    } else if ("picture" in said) {
      void track("screen", said.picture);
      near.picture(said.picture);
    } else if ("failed" in said) near.over(problemOf(said.failed).message);
    else if ("over" in said) near.over();
  });
  let movedAt = 0;
  return {
    ...screen,
    input(inputs: ScreenInput[]) {
      // Where a pointer goes is on the pictures. That it moves shows that somebody is there.
      const worth = inputs.filter((one) => typeof one !== "object" || !("move" in one));
      const moved = worth.length < inputs.length && Date.now() - movedAt > 1000;
      if (moved) movedAt = Date.now();
      if (worth.length || moved) void track("in", JSON.stringify(worth));
      screen.input(inputs);
    },
  };
}
