import { createHash } from "node:crypto";
import type { ConnectionSettings } from "@hirz/contracts";
import { Client } from "ssh2";
import { rotating } from "../credentials";
import { fromDriver, type Reach } from "../databases/sql";
import { type Fetch, ProviderError } from "../http";
import { named } from "../sync";

const title = "The server";
type Login = { username: string } & ({ password: string } | { privateKey: string });
export function sshConnection(settings: ConnectionSettings<"ssh">, _send: Fetch, reach: Reach) {
  let shown = settings.hostKey;
  const open = async <T>(login: Login, work: (client: Client) => Promise<T>): Promise<T> => {
    const client = new Client();
    try {
      const at = await reach(settings.host, settings.port);
      await new Promise<void>((done, fail) => {
        client.on("ready", done);
        client.on("error", fail);
        // Some servers ask for the password as if a person sat there.
        client.on("keyboard-interactive", (_name, _text, _language, asked, answer) =>
          answer(asked.map(() => ("password" in login ? login.password : ""))),
        );
        client.connect({
          ...at,
          ...login,
          tryKeyboard: "password" in login,
          readyTimeout: 15_000,
          hostVerifier: (key: Buffer) => {
            const print = `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
            shown ??= print;
            return shown === print;
          },
        });
      });
      return await work(client);
    } catch (error) {
      if (/host.*(verif|denied)/i.test((error as Error).message))
        throw new ProviderError(title, 400, "host_key", "The server shows another host key than before.");
      const hide = "password" in login ? [login.password] : [];
      throw fromDriver(title, error, (_, message) => /authentication methods failed/i.test(message), hide);
    } finally {
      client.end();
    }
  };
  /** One command. What is secret goes in through its input, where no list of processes shows it. */
  const run = (client: Client, command: string, input = "") =>
    new Promise<string>((done, fail) =>
      client.exec(command, (error, channel) => {
        if (error) return fail(error);
        let [out, bad] = ["", ""];
        channel.on("data", (chunk: Buffer) => {
          out += chunk;
        });
        channel.stderr.on("data", (chunk: Buffer) => {
          bad += chunk;
        });
        channel.on("close", (code: number) => (code ? fail(new Error(bad.trim() || `code ${code}`)) : done(out)));
        channel.end(input);
      }),
    );
  const own: Login = settings.privateKey
    ? { username: settings.user, privateKey: settings.privateKey }
    : { username: settings.user, password: settings.password! };
  return {
    as: <T>(work: (run: (command: string, input?: string) => Promise<string>) => Promise<T>) =>
      open(own, (client) => work((command, input) => run(client, command, input))),
    signIn: (username: string, password: string) => open({ username, password }, async () => undefined),
    check: () => open(own, async (client) => (await run(client, "id -un")).trim()),
    /** The host key that it showed the first time holds from then on. */
    learned: () => ({ hostKey: shown }),
  };
}
type Server = ReturnType<typeof sshConnection>;

export const unixRotation = rotating<Server, "unix-linux-local-account">("unix-linux-local-account", {
  rotor: ({ as, signIn }, { sudo }) => ({
    how: "turns",
    set(account, password) {
      if (!/^[\w.][\w.-]*\$?$/.test(account))
        throw new ProviderError(title, 400, "bad_name", `${account.slice(0, 40)} is not the name of an account.`);
      return as((run) => run(sudo ? "sudo -n chpasswd" : "chpasswd", `${account}:${password}\n`));
    },
    check: signIn,
    fields: (username, password) => ({ username, password }),
  }),
  choices: {
    accounts: ({ as }) =>
      as(async (run) => {
        const lines = (await run("getent passwd || cat /etc/passwd")).split("\n").map((line) => line.split(":"));
        return named(lines.filter(([, , id]) => Number(id) >= 1000 && Number(id) < 65_000).map(([user]) => user));
      }),
  },
});
