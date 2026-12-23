import { $ } from "bun";
import type { Route } from "./clouds";

const user = "Administrator";
const password = "boss-password";
/**
 * A Windows computer behind WinRM. The scripts really run, in PowerShell. Only
 * what Windows alone has is played by `before`, which stands in front of each.
 */
export async function windows(name: string, before: string, own = (script: string, input: string) => [script, input]) {
  const image = "mcr.microsoft.com/powershell:7.5-ubuntu-24.04";
  const box = (await $`docker run -d --rm --network host --entrypoint sleep ${image} 1200`.quiet().text()).trim();
  const shells = new Map<string, { script: string; input: string }>();
  const pwsh = async (script: string, input = "") => {
    const text = Buffer.from(before + script, "utf16le").toString("base64");
    const done =
      await $`docker exec -i ${box} pwsh -NoProfile -NonInteractive -EncodedCommand ${text} < ${new Response(input)}`
        .quiet()
        .nothrow();
    return [done.stdout.toString(), done.stderr.toString(), done.exitCode] as const;
  };
  const soap = (body: string) => new Response(`<s:Envelope><s:Body>${body}</s:Body></s:Envelope>`);
  const route: Route = async (request) => {
    if (request.headers.get("authorization") !== `Basic ${btoa(`${user}:${password}`)}`)
      return new Response("", { status: 401 });
    const xml = await request.text();
    const action = /Action[^>]*>([^<]+)</.exec(xml)![1]!.split("/").at(-1);
    const id = /Name="ShellId">([^<]+)</.exec(xml)?.[1] ?? "";
    if (action === "Create") {
      const made = crypto.randomUUID();
      shells.set(made, { script: "", input: "" });
      return soap(`<w:Selector Name="ShellId">${made}</w:Selector>`);
    }
    const shell = shells.get(id)!;
    if (action === "Command") {
      shell.script = Buffer.from(/-EncodedCommand (\S+?)</.exec(xml)![1]!, "base64").toString("utf16le");
      return soap("<rsp:CommandId>one</rsp:CommandId>");
    }
    if (action === "Send") shell.input = Buffer.from(/<r:Stream[^>]*>([^<]*)</.exec(xml)![1]!, "base64").toString();
    if (action === "Receive") {
      const { script, input } = shell;
      const [out, bad, code] = script.includes("MachineName")
        ? ([`${name.toUpperCase()}\\${user}\r\n`, "", 0] as const)
        : await pwsh(...(own(script, input) as [string, string]));
      const stream = (name: string, text: string) =>
        `<rsp:Stream Name="${name}" CommandId="one">${Buffer.from(text).toString("base64")}</rsp:Stream>`;
      return soap(
        `${stream("stdout", out)}${stream("stderr", bad)}<rsp:CommandState State="x/CommandState/Done"><rsp:ExitCode>${code}</rsp:ExitCode></rsp:CommandState>`,
      );
    }
    return soap("");
  };
  return {
    pwsh,
    /** Without PowerShell, which takes a second to start. */
    sh: (script: string) => $`docker exec ${box} sh -c ${script}`.quiet().nothrow().text(),
    connection: ["winrm", { url: `https://${name}.example.com:5986`, user, password }] as [
      "winrm",
      Record<string, unknown>,
    ],
    routes: { [`${name}.example.com:5986`]: route },
    // The answer that says how it went is the one that gets lost.
    isWrite: (_: Request, body: string) => /Receive</.test(body) || /shell\/Receive/.test(body),
    stop: async () => void (await $`docker rm -f ${box}`.quiet().nothrow()),
  };
}
