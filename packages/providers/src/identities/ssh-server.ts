import { createHash } from "node:crypto";
import { type ConnectionSettings, usualFolders } from "@hirz/contracts";
import { Client } from "ssh2";
import { rotating } from "../credentials";
import { fromDriver, type Reach } from "../databases/sql";
import { type Fetch, ProviderError } from "../http";
import { type Lying, named, pemsOf } from "../sync";

const title = "The server";
/** What a system trusts from the start. That is a list of others, and nothing that this server shows. */
const trusted = [
  "/etc/ssl/certs/java",
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/ca-trust",
  // Every old one is still in there. Those that count are looked at below.
  "/etc/letsencrypt/archive",
  "/etc/ca-certificates",
  "/usr/share/ca-certificates",
  "/usr/local/share/ca-certificates",
  "'*/overlay2'",
  "'*/io.containerd.*'",
  "'*/node_modules'",
  "'*/site-packages'",
  "'*/dist-packages'",
];
export const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
const pemFrom = (base64: string) => `-----BEGIN CERTIFICATE-----\n${base64.trim()}\n-----END CERTIFICATE-----`;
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
      if (error instanceof ProviderError) throw error;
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
        channel.on("close", (code: number) => {
          if (!code) return done(out);
          // What a command says is about the command, and never about the way to the server.
          const said = bad.trim().split("\n")[0]!.slice(0, 300) || `code ${code}`;
          fail(new ProviderError(title, 400, "refused", `${title} refused: ${said}`));
        });
        channel.end(input);
      }),
    );
  const own: Login = settings.privateKey
    ? { username: settings.user, privateKey: settings.privateKey }
    : { username: settings.user, password: settings.password! };
  return {
    as: <T>(work: (run: (command: string, input?: string) => Promise<string>) => Promise<T>) =>
      open(own, (client) => work((command, input) => run(client, command, input))),
    /** Only what stands between the lines of a certificate leaves the server. A private key beside it does not. */
    async certificates({ folders = [] }: { folders?: string[] }) {
      const places = (folders.length ? folders : usualFolders).map(quoted).join(" ");
      const names = (all: string[]) => all.map((name) => `-iname '*.${name}'`).join(" -o ");
      const left = trusted.map((path) => `-path ${path}`).join(" -o ");
      const find = (kinds: string[]) =>
        `find ${places} \\( ${left} \\) -prune -o -type f -size -1024k \\( ${names(kinds)} \\) `;
      const show = `-exec awk '
          FNR == 1 { print "@@ " FILENAME }
          /-----BEGIN ([A-Z0-9]+ )?CERTIFICATE-----/ { on = 1 }
          on { print }
          /-----END ([A-Z0-9]+ )?CERTIFICATE-----/ { on = 0 }' {} + 2>/dev/null`;
      const script = [
        `find -L /etc/letsencrypt/live -name cert.pem ${show}`,
        `${find(["pem", "crt", "cer", "cert", "chain", "bundle", "combined"])}${show}`,
        // Those without letters begin with the byte 0x30.
        `${find(["der", "crt", "cer"])}-exec sh -c 'for one; do
          [ "$(head -c 1 "$one" | od -An -tx1 | tr -d " ")" = 30 ] || continue
          echo "@= $one"; base64 < "$one"; done' sh {} + 2>/dev/null`,
        `for one in ${places}; do [ ! -d "$one" ] || find "$one" -maxdepth 6 ! -readable -type d 2>/dev/null; done | head -n 1 | sed 's/^/@! /'`,
      ].join("\n");
      const said = await this.as((run) => run(`${script}\ntrue`));
      const found: Lying[] = [];
      let hidden = false;
      for (const piece of said.split(/^@(?=[=@!] )/m)) {
        const [head = "", ...lines] = piece.split("\n");
        const place = head.slice(2);
        const body = lines.join("\n");
        if (head.startsWith("!")) hidden = true;
        const pems = head.startsWith("=") ? [pemFrom(body)] : pemsOf(body);
        if (place && pems.length) found.push({ place, pems });
      }
      return { found, ...(hidden && { problem: `${settings.user} may not look into every folder.` }) };
    },
    signIn: (username: string, password: string) => open({ username, password }, async () => undefined),
    check: () => open(own, async (client) => (await run(client, "id -un")).trim()),
    /** The host key that it showed the first time holds from then on. */
    learned: () => ({ hostKey: shown }),
  };
}
export type Server = ReturnType<typeof sshConnection>;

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
