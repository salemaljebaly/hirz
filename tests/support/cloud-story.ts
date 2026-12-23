import { expect } from "bun:test";
import { contract } from "@hirz/contracts";
import type { internet } from "./linux-server";
import { Client } from "./server";

type Net = Awaited<ReturnType<typeof internet>>;
const place = { environment: "dev" };

/**
 * A server at a cloud, from its first start to the next one: what the cloud
 * runs on a bare machine ends in a sign-in page with a certificate. Then the
 * machine is taken away, and a new one goes on from what the cloud kept.
 */
export async function cloudStory(
  net: Net,
  options: {
    /** What the machine with this address runs when it starts. */
    script(address: string): Promise<string>;
    /** The stand-ins, as settings of the server. */
    clouds: Record<string, string>;
    /** Where the person finds the link, when the script does not print it. */
    link?(said: string): Promise<string> | string;
    /** The root key as the cloud keeps it. */
    rootKey(): Promise<string>;
    remove?(): Promise<void>;
    /** Where the machine writes down what the installation said, when the script does not print it. */
    said?: string;
  },
) {
  const linkOf = options.link ?? ((said) => /https:\/\/\S+#setup=\w+/.exec(said)![0]);
  const read = async (who: Client) =>
    (await who.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } })).value;
  const first = await net.server(`${net.range}.20`);
  const said = await first.boot(await options.script(first.ip), options.clouds);
  const link = new URL(await linkOf(said));
  expect(link.origin).toBe(first.url);
  expect((await fetch(link, { tls: { ca: net.ca } })).status).toBe(200);
  const boss = new Client(first.url, first.url, net.ca);
  const code = new URLSearchParams(link.hash.slice(1)).get("setup")!;
  const person = await boss.signUp("Boss", undefined, undefined, { "x-hirz-setup-code": code });
  await boss.call(contract.organizations.create, { body: { name: "Home" } });
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: { ...place, secrets: [{ name: "KEY", value: "written last" }] },
  });
  expect(await options.rootKey()).toBe((await first.sh("hirz-server root-key")).trim());

  // The machine is told to stop, like at every cloud, and that is when its last backup goes out.
  await first.destroy();
  await options.remove?.();

  const second = await net.server(`${net.range}.21`);
  const next = await second.boot(await options.script(second.ip), options.clouds);
  expect(options.said ? await second.sh(`cat ${options.said}`) : next).toContain("with everything from hirz-");
  const again = new Client(second.url, second.url, net.ca);
  expect((await again.signIn(person.email, person.password)).status).toBe(200);
  expect(await read(again)).toBe("written last");
}
