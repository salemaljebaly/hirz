import { connect, type Socket } from "node:net";
import { connect as connectSecurely } from "node:tls";
import { type Given, type Input, type Part, parts, screenModule } from "./module";

export type Said =
  | { believed: true }
  | { ready: { width: number; height: number } }
  | { picture: Uint8Array }
  /** The server ended it. */
  | { over: string }
  | { failed: { code: "denied" | "unproven" | "negotiation" | "redirected" | "protocol" | "away"; why: string } };
export type Place = { host: string; port: number };

/** So many pictures a second, and so many on their way. More would only be late. */
const [between, onTheirWay] = [40, 3];
const patience = 20_000;

/** Connects to the server, and tells what is on its screen. */
export async function screenSession(at: Place, given: Given, say: (said: Said) => void) {
  const module = await screenModule();
  let done = false;
  let waiting = 0;
  let drawnAt = 0;
  let timer: Timer | undefined;
  let socket: Socket = connect(at);
  const end = (said?: Said) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    clearTimeout(slow);
    socket.destroy();
    if (said) say(said);
  };
  const away = (why: string) => end({ failed: { code: "away", why } });
  const slow = setTimeout(() => away("It takes too long to answer."), patience);

  /** Draws when somebody is there to look, and not more often than anybody sees. */
  const draw = () => {
    if (done || timer || waiting >= onTheirWay || !module.changed()) return;
    const left = drawnAt + between - Date.now();
    if (left > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        draw();
      }, left);
      return;
    }
    drawnAt = Date.now();
    for (const { data } of module.draw()) {
      waiting++;
      say({ picture: data.slice() });
    }
  };
  const work = (ask: () => Part[]) => {
    if (done) return;
    let all: Part[];
    try {
      all = ask();
    } catch (error) {
      return end({ failed: { code: "protocol", why: module.last() || (error as Error).message } });
    }
    for (const { kind, data } of all) {
      if (kind === parts.send) socket.write(data);
      else if (kind === parts.secure) secure();
      else if (kind === parts.believed) {
        say({ believed: true });
        if (given.check) end();
      } else if (kind === parts.ready) {
        clearTimeout(slow);
        const view = new DataView(data.buffer, data.byteOffset);
        say({ ready: { width: view.getUint16(0), height: view.getUint16(2) } });
      } else if (kind === parts.over) end({ over: text(data) });
      else if (kind === parts.failed) {
        const [code, ...why] = text(data).split("\n");
        end({ failed: { code: code as "protocol", why: why.join("\n") } });
      }
    }
    draw();
  };
  const listen = (from: Socket) => {
    from.on("data", (bytes) => work(() => module.read(bytes as Buffer)));
    from.on("error", (error) => away(error.message));
    from.on("close", () => away("The server hung up."));
  };
  /**
   * Servers of Windows sign their certificates themselves. Who it is proves the
   * next step, which is bound to this certificate: a server that does not know
   * the password already cannot answer it, and never gets to see it.
   */
  const secure = () => {
    const plain = socket;
    plain.removeAllListeners("data");
    plain.removeAllListeners("close");
    const encrypted = connectSecurely({ socket: plain, rejectUnauthorized: false }, () =>
      work(() => module.secured(encrypted.getPeerCertificate().raw)),
    );
    socket = encrypted;
    listen(encrypted);
  };
  listen(socket);
  socket.once("connect", () => work(() => module.open(given)));

  return {
    input: (inputs: Input[]) => work(() => module.input(inputs)),
    /** So many pictures were looked at. */
    took(count: number) {
      waiting = Math.max(0, waiting - count);
      draw();
    },
    close: () => end(),
  };
}
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
export type ScreenSession = Awaited<ReturnType<typeof screenSession>>;
