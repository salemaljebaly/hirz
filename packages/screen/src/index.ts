import type { Given, Input } from "./module";
import type { Place, Said } from "./session";
import type { ToScreen } from "./worker";

export type { Given as ScreenLogin, Input as ScreenInput } from "./module";
export type { Said as ScreenSaid } from "./session";

/** Opens the screen of a server, in a thread of its own. `file` is where `worker.ts` of this package lies. */
export function openScreen(file: string | URL, at: Place, given: Given, say: (said: Said) => void) {
  const worker = new Worker(file);
  let done = false;
  const end = () => {
    done = true;
    worker.terminate();
  };
  const tell = (message: ToScreen) => {
    if (!done) worker.postMessage(message);
  };
  worker.onmessage = ({ data }: MessageEvent<Said>) => {
    if (done) return;
    if ("over" in data || "failed" in data || ("believed" in data && given.check)) end();
    say(data);
  };
  worker.onerror = ({ message }) => {
    if (done) return;
    end();
    say({ failed: { code: "protocol", why: message } });
  };
  tell({ at, given });
  return {
    input: (input: Input[]) => tell({ input }),
    took: (took: number) => tell({ took }),
    close: end,
  };
}
export type OpenScreen = ReturnType<typeof openScreen>;

/** Tries a password at a server, without a session there. Nothing means that it works. */
export const tryScreen = (file: string | URL, at: Place, given: Given) =>
  new Promise<Extract<Said, { failed: unknown }>["failed"] | undefined>((done) => {
    openScreen(file, at, { ...given, check: true }, (said) => {
      if ("believed" in said) done(undefined);
      else if ("failed" in said) done(said.failed);
      else if ("over" in said) done({ code: "protocol", why: said.over });
    });
  });
