import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { internet } from "../support/linux-server";
import { Client } from "../support/server";

let net: Awaited<ReturnType<typeof internet>>;
let server: Awaited<ReturnType<typeof net.server>>;
beforeAll(async () => {
  net = await internet();
  await net.publish("0.1.0");
}, 400_000);
afterAll(() => net?.stop(), 120_000);

const place = { environment: "dev" };
const linkOf = (text: string) => /https:\/\/\S+#setup=(\w+)/.exec(text)!;
const client = (url: string) => new Client(url, url, net.ca);
const read = async (who: Client) =>
  (await who.call(contract.secrets.get, { project: "shop", name: "KEY", query: { ...place, reveal: true } })).value;
const storage = () => ({ "?region=eu-west-1": `?region=eu-west-1&endpoint=${net.storage}` });
let boss: Client;
let person: { email: string; password: string };
let rootKey: string;

test("one command on a bare Linux server ends in a sign-in page with a certificate", async () => {
  server = await net.server("203.0.113.10");
  const said = (await server.guide(""))[0]!.said;
  const [link, code] = linkOf(said);
  expect(link).toStartWith("https://203.0.113.10/sign-up#setup=");

  // The certificate is for the address itself, from the authority, and good for six days.
  const page = await fetch(link!, { tls: { ca: net.ca } });
  expect(page.status).toBe(200);
  const shown = await server.sh(
    `echo | openssl s_client -connect 203.0.113.10:443 2>/dev/null | openssl x509 -noout -ext subjectAltName -checkend ${7 * 86_400} || true`,
  );
  expect(shown).toContain("IP Address:203.0.113.10");
  expect(shown).toContain("will expire");
  const plain = await fetch("http://203.0.113.10/sign-in", { redirect: "manual" });
  expect([plain.status, plain.headers.get("location")]).toEqual([308, "https://203.0.113.10/sign-in"]);

  // Whoever finds the address before its owner does not get the server.
  await expect(client(server.url).signUp("Stranger")).rejects.toThrow("SETUP_CODE_NEEDED");
  boss = client(server.url);
  person = await boss.signUp("Boss", undefined, undefined, { "x-hirz-setup-code": code! });
  await boss.call(contract.organizations.create, { body: { name: "Home" } });
  await boss.call(contract.projects.create, { body: { name: "Shop" } });
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: { ...place, secrets: [{ name: "KEY", value: "first" }] },
  });

  // Nobody else on the machine reads the settings, and only the door is open.
  expect((await server.sh("stat -c %a /opt/hirz /opt/hirz/.env")).trim().split("\n")).toEqual(["700", "600"]);
  const open = await server.sh(
    "ss -Hltn | awk '{ print $4 }' | grep -vE '^(127\\.|\\[::1\\])' | sed 's/.*://' | sort -u",
  );
  expect(open.trim().split("\n").sort()).toEqual(["443", "80"]);
  expect(await server.sh("systemctl is-active hirz-backup.timer")).toBe("active\n");
}, 400_000);

test("backups go to a storage, also the last one when the machine goes, and a new machine goes on with them", async () => {
  await server.sh(`curl -fsS -X PUT ${net.storage}/my-bucket`);
  const steps = await server.guide(
    "Backups",
    { ...storage(), "hirz-20261222-021500.dump": "$(sudo ls /opt/hirz/backups | tail -1)" },
    ["test", "test"],
  );
  expect(steps[0]!.said).toContain(`Copied hirz-`);
  // The terminal also shows what Docker says on the way.
  rootKey = steps[1]!.said.trim().split("\n").at(-1)!;
  expect(rootKey).toMatch(/^[0-9a-f]{64}$/);
  // Written after the last backup by hand, a moment before the machine is deleted at its provider.
  await boss.call(contract.secrets.write, {
    project: "shop",
    body: { ...place, secrets: [{ name: "KEY", value: "last" }] },
  });
  await server.destroy();

  server = await net.server("203.0.113.11", "ubuntu:24.04");
  const moved = await server.guide("Move to another server", {
    ...storage(),
    "AWS_ACCESS_KEY_ID=…": "AWS_ACCESS_KEY_ID=test",
    "AWS_SECRET_ACCESS_KEY=…": "AWS_SECRET_ACCESS_KEY=test",
    "HIRZ_ROOT_KEY=…": `HIRZ_ROOT_KEY=${rootKey}`,
  });
  expect(moved[0]!.said).toContain("with everything from hirz-");
  boss = client(server.url);
  expect((await boss.signIn(person.email, person.password)).status).toBe(200);
  expect(await read(boss)).toBe("last");
}, 400_000);

test("an update keeps everything, and one that does not start goes back by itself", async () => {
  await net.publish("0.2.0");
  expect(await server.update()).toContain("Hirz 0.2.0 runs at https://203.0.113.11");
  expect(await server.sh("hirz-server status")).toMatch(/Version +0\.2\.0/);
  expect(await read(boss)).toBe("last");

  // A version whose server stops at once.
  writeFileSync(join(net.folder, "Dockerfile"), 'FROM hirz/server:test\nCMD ["false"]\n');
  await net.publish("0.3.0", { server: join(net.folder, "Dockerfile") });
  await expect(server.update()).rejects.toThrow("so 0.2.0 runs again. Nothing is lost.");
  expect(await server.sh("hirz-server status")).toMatch(/Version +0\.2\.0/);
  expect(await read(boss)).toBe("last");
}, 400_000);

test("removing it leaves the data until one says so, and then nothing", async () => {
  await server.sh("hirz-server remove");
  expect(await server.sh("docker ps -a --format '{{.Names}} {{.Image}} {{.Command}} {{.Status}}'")).toBe("");
  await expect(fetch(server.url, { tls: { ca: net.ca } })).rejects.toThrow();
  await net.publish("0.2.0");
  expect(await server.install()).toContain("Hirz 0.2.0 runs at");
  expect(await read(boss)).toBe("last");

  await server.sh("hirz-server remove --with-data");
  expect(
    await server.sh(
      "docker ps -a --format '{{.Names}}'; docker volume ls -q; docker images -q; docker network ls -q --filter type=custom",
    ),
  ).toBe("");
  expect(
    await server.sh(
      "ls -d /opt/hirz /usr/local/bin/hirz-server /etc/systemd/system/*hirz* /etc/systemd/system/*/hirz* 2>/dev/null || true",
    ),
  ).toBe("");
}, 300_000);

test("with a domain, and removed the way the guide says", async () => {
  const domain = "secrets.example.com";
  const own = await net.server("203.0.113.12", "ubuntu:26.04", domain);
  const steps = await own.guide("The address");
  expect(steps[0]!.said).toContain(`https://${domain}/sign-up#setup=`);
  const shown = await own.sh(
    `echo | openssl s_client -connect ${own.ip}:443 -servername ${domain} 2>/dev/null | openssl x509 -noout -ext subjectAltName`,
  );
  expect(shown).toContain(`DNS:${domain}`);
  // Every line of the table, as somebody would type it.
  const table = readFileSync(join(import.meta.dir, "../../docs/deploy/server.md"), "utf8").matchAll(
    /^\| .*?`sudo (hirz-server [^`]+)`/gm,
  );
  const lines = [...table].map(([, line]) => line!).filter((line) => !/ (update|administrators) ?/.test(line));
  expect(lines.length).toBeGreaterThan(4);
  for (const line of lines) await own.sh(`printf 'smtp://mail.example.com\\n' | ${line} | head -20`);
  await own.guide("Remove it");
  expect(await own.sh("docker ps -aq; docker volume ls -q; ls -d /opt/hirz 2>/dev/null || true")).toBe("");
}, 300_000);
