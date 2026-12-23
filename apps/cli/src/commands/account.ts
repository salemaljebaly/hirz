import { hostname } from "node:os";
import { contract } from "@hirz/contracts";
import { newKey, sha256 } from "@hirz/crypto";
import { command } from "../command";
import { exits, Stop } from "../output";
import { forgetToken, saveToken } from "../store";

const openBrowser = (page: string) => {
  // The server sent it, and what opens it here also opens files and starts programs.
  const url = URL.canParse(page) ? new URL(page).href : "";
  if (!/^https?:/.test(url)) return;
  const [program, ...args] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  try {
    Bun.spawn([program!, ...args], { stdio: ["ignore", "ignore", "ignore"] }).unref();
  } catch {}
};

export const login = command({
  name: "login",
  about: "Sign in through the dashboard",
  options: {
    "no-browser": { type: "boolean", about: "Only print the address" },
    "token-stdin": { type: "boolean", about: "Read a token from standard input" },
  },
  examples: ["hirz login --server https://secrets.example.com"],
  async run({ out, open, server, env }, _, options) {
    if (options["token-stdin"]) {
      const token = (await new Response(Bun.stdin.stream()).text()).trim();
      const kept = await saveToken(server, token);
      return out.print({ server, kept }, `Signed in to ${server}.`);
    }
    const secret = newKey().toString("hex");
    const started = await open(contract.devices.start, {
      body: { name: `${env.USER ?? "someone"} on ${hostname()}`.slice(0, 100), proof: sha256(secret) },
    });
    out.note(
      out.json
        ? `Open ${started.page} and approve the code ${started.code}`
        : `\n  Open   ${out.bold(started.page)}\n  Code   ${out.bold(started.code)}\n`,
    );
    if (!options["no-browser"] && process.stderr.isTTY) openBrowser(started.page);
    while (Date.now() < Date.parse(started.expiresAt)) {
      await Bun.sleep(started.everySeconds * 1000);
      const answer = await open(contract.devices.claim, { device: started.id, body: { secret } });
      if (!answer.token) continue;
      const kept = await saveToken(server, answer.token);
      return out.print(
        { server, person: answer.person, organization: answer.organization, kept },
        `Signed in as ${answer.person} in ${answer.organization?.name}.`,
      );
    }
    throw new Stop("Nobody approved the code in time.", "timed_out", exits.notSignedIn);
  },
});
export const logout = command({
  name: "logout",
  about: "Sign out and end the token",
  async run({ out, call, server, token }) {
    void token;
    await call(contract.tokens.revokeSelf).catch(() =>
      out.note("The server could not end the token. It is removed from this computer."),
    );
    await forgetToken(server);
    out.print({ done: true }, "Signed out.");
  },
});
export const whoami = command({
  name: "whoami",
  about: "Show who you are and where",
  async run({ out, call, server }) {
    const { actor, organization } = await call(contract.organizations.session);
    out.print(
      { server, actor, organization },
      `${actor.name}${actor.email ? ` <${actor.email}>` : ""} in ${organization?.name ?? "no organisation"}, ${server}`,
    );
  },
});
