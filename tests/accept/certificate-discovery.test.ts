import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { certificatePlaces, certificateSearches as searchRows } from "@hirz/db";
import { $ } from "bun";
import { eq, sql } from "drizzle-orm";
import { work } from "../../apps/api/src/jobs";
import { runSearch } from "../../apps/api/src/modules/certificates/search/run";
import { start } from "../../apps/api/src/services";
import { at, certificateServer, started } from "../support/certificates";
import { commandLine, until } from "../support/cli";
import { container } from "../support/container";
import { cluster } from "../support/emulators";
import { scratch } from "../support/scratch";
import { join as invite, refused } from "../support/server";

const { certificateSearches, certificates, connections, events, gateways } = contract;
const range = "10.211.9";
const net = `hirz-net-${Math.floor(Math.random() * 1e6)}`;
const folder = scratch("hirz-discovery");
const ends: (() => unknown)[] = [];
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];

let worker: Awaited<ReturnType<typeof start>>;
type Planted = { name: string; pem: string; key: string; print: string };
/** Everything that was put somewhere, by its name. Nothing else may be found, and all of this must be. */
const planted = new Map<string, Planted>();
async function plant(name: string, options: { key?: string[]; days?: number; more?: string[] } = {}) {
  const [key, cert] = [join(folder, `${name}.key`), join(folder, `${name}.pem`)];
  const kind = options.key ?? ["ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"];
  await $`openssl req -x509 -newkey ${kind} -nodes -days ${options.days ?? 60} -subj ${`/CN=${name}`} -addext ${`subjectAltName=DNS:${name}`} ${options.more ?? []} -keyout ${key} -out ${cert}`.quiet();
  await $`chmod 644 ${key}`;
  const pem = await Bun.file(cert).text();
  const print = (await $`openssl x509 -in ${cert} -noout -fingerprint -sha256`.text()).split("=")[1]!;
  const one = { name, pem, key: await Bun.file(key).text(), print: print.trim() };
  planted.set(name, one);
  return one;
}
const host = async (name: string, ip: number, args: string[], command: string[] = []) => {
  await $`docker run -d --network ${net} --ip ${`${range}.${ip}`} --name ${net}-${name} -v ${folder}:/plant ${args} ${command}`.quiet();
  ends.unshift(() => $`docker rm -fv ${net}-${name}`.quiet().nothrow().text());
  return (...inside: string[]) => $`docker exec ${net}-${name} ${inside}`.quiet().text();
};
const web = (name: string, ip: number, file: string) => {
  writeFileSync(join(folder, `${name}.conf`), file);
  return host(name, ip, ["nginx:alpine"], ["nginx", "-c", `/plant/${name}.conf`, "-g", "daemon off;"]);
};
const site = (more: string, ...names: string[]) =>
  `server { ${more} ${names.map((name) => `ssl_certificate /plant/${name}.pem; ssl_certificate_key /plant/${name}.key;`).join(" ")} return 200; }`;
const http = (...servers: string[]) => `events {} http { ${servers.join("\n")} }`;

const make = (name: string, kind: "network" | "kubernetes" | "server", settings: object) =>
  boss.call(certificateSearches.create, { ...at, body: { name, kind, settings: { ...settings }, everyHours: null } });
type Search = Awaited<ReturnType<typeof make>>;
const listed = async (id: string) =>
  (await boss.call(certificateSearches.list, at)).items.find((one) => one.id === id)!;
/** Until this run is over. A worker does it, as it would anywhere. */
const over = (search: Search, seconds = 90) =>
  until(async () => {
    const now = await listed(search.id);
    return !now.busy && now.lastRunAt !== search.lastRunAt ? now : undefined;
  }, seconds);
const look = async (id: string) => {
  const before = await listed(id);
  await boss.call(certificateSearches.run, { ...at, search: id });
  return over(before);
};
const all = async () => {
  const { items } = await boss.call(certificates.list, { ...at, query: { limit: 200 } });
  return Promise.all(items.map(({ id }) => boss.call(certificates.get, { ...at, certificate: id })));
};
const placesOf = async (name: string) => {
  const ones = (await all()).filter((one) => one.names.includes(name) || one.name === name);
  expect(ones.length, `how often ${name} is there`).toBeLessThanOrEqual(1);
  return ones[0]?.places.map(({ place, serverName }) => (serverName ? `${place} ${serverName}` : place)).sort();
};

const inNetwork = ["www", "shop", "dual-rsa", "dual-ec", "db", "mail", "guarded", "old", "side"];
beforeAll(async () => {
  ({ server, boss } = await certificateServer());
  worker = await start(server.config, { worker: true, mail: async () => {} });
  await work(worker);
  server.config.HIRZ_ALLOW_PRIVATE_TARGETS = true;
  const rsa = ["rsa:2048"];
  for (const name of inNetwork)
    await plant(name, name === "dual-rsa" || name === "www" ? { key: rsa } : name === "old" ? { days: 1 } : {});
  await $`docker network create ${net} --subnet ${`${range}.0/26`}`.quiet();
  ends.push(() => $`docker network rm ${net}`.quiet().nothrow().text());
  await web(
    "web",
    10,
    http(
      site("listen 443 ssl default_server;", "www"),
      site("listen 443 ssl; server_name shop.corp;", "shop"),
      site("listen 443 ssl; server_name dual.corp;", "dual-rsa", "dual-ec"),
      site("listen 8443 ssl; ssl_verify_client on; ssl_client_certificate /plant/www.pem;", "guarded"),
    ),
  );
  // The same one on two more doors, and one that ends tomorrow on a port that nobody expects.
  await web("web-2", 11, http(site("listen 443 ssl; listen 8443 ssl;", "www"), site("listen 9999 ssl;", "old")));
  // Speaks, and has no certificate at all.
  await web("plain", 12, http("server { listen 443; return 200; }"));
  const postgres = await host("db", 13, ["-e", "POSTGRES_PASSWORD=x", "postgres:19-alpine"]);
  await until(
    () =>
      postgres("pg_isready", "-h", "127.0.0.1").then(
        () => true,
        () => false,
      ),
    40,
  );
  await postgres(
    "sh",
    "-c",
    `cp /plant/db.key /plant/db.pem /tmp; chown postgres /tmp/db.*; chmod 600 /tmp/db.key
     psql -U postgres -c "alter system set ssl_cert_file='/tmp/db.pem'" -c "alter system set ssl_key_file='/tmp/db.key'" -c "alter system set ssl=on" -c "select pg_reload_conf()"`,
  );
  const door = (port: number, protocol: string) =>
    `server { listen ${port}; protocol ${protocol}; starttls on; ssl_certificate /plant/mail.pem; ssl_certificate_key /plant/mail.key; }`;
  await web(
    "mail",
    14,
    `events {} mail { server_name mail; auth_http 127.0.0.1:1; ${door(25, "smtp")} ${door(587, "smtp")} ${door(143, "imap")} }`,
  );
  await web("side", 15, http(site("listen 443 ssl;", "side")));
}, 180_000);
afterAll(async () => {
  for (const end of ends) await end();
  await worker?.stop();
  await server?.stop();
}, 60_000);

let first: Search;
test("every certificate that was planted in a network is found, and none twice", async () => {
  first = await make("Office", "network", {
    targets: [`${range}.0/27`, `${range}.11:9999`, `${range}.10`],
    names: ["shop.corp", "dual.corp"],
  });
  expect(first).toMatchObject({ busy: true, lastRunAt: null, found: 0 });
  // Another one looks at the same places at the same time.
  const second = await make("Office again", "network", { targets: [`${range}.8-15`], names: ["shop.corp"] });
  const [done] = await Promise.all([over(first), over(second)]);
  expect(done).toMatchObject({ problem: null, found: inNetwork.length, nextRunAt: null });

  const found = await all();
  expect(found.map(({ name }) => name).sort()).toEqual([...inNetwork].sort());
  for (const one of found) {
    const { print, pem } = planted.get(one.name)!;
    expect(one.versions.map(({ fingerprint }) => fingerprint)).toEqual([print]);
    expect(one).toMatchObject({ via: "found", hasKey: false, versions: [{ certificate: pem }] });
  }
  // Each place once for each of the searches.
  const seen = async (name: string) => [...new Set(await placesOf(name))];
  expect(await seen("www")).toEqual([`${range}.10:443`, `${range}.11:443`, `${range}.11:8443`]);
  expect(await seen("shop")).toEqual([`${range}.10:443 shop.corp`]);
  expect(await seen("dual-ec")).toEqual([`${range}.10:443 dual.corp`]);
  expect(await seen("dual-rsa")).toEqual([`${range}.10:443 dual.corp`]);
  expect(await seen("mail")).toEqual([`${range}.14:143`, `${range}.14:25`, `${range}.14:587`]);
  expect(await seen("db")).toEqual([`${range}.13:5432`]);
  // The same again adds nothing.
  await Promise.all([look(first.id), look(second.id)]);
  expect((await all()).map(({ id }) => id).sort()).toEqual(found.map(({ id }) => id).sort());

  const told = (await boss.call(events.list, { ...at, query: { limit: 50 } })).items.filter(
    ({ kind }) => kind === "certificates.found",
  );
  expect(told.reduce((sum, { data }) => sum + (data as { count: number }).count, 0)).toBe(inNetwork.length);
  await boss.call(certificateSearches.delete, { ...at, search: second.id });
  expect(await all()).toHaveLength(inNetwork.length);
}, 120_000);

test("a new certificate takes the place of the old one, and a server that is off is not forgotten", async () => {
  await plant("side-2");
  await $`docker exec ${net}-side sh -c ${"sed -i s/side.pem/side-2.pem/ /plant/side.conf; sed -i s/side.key/side-2.key/ /plant/side.conf; nginx -c /plant/side.conf -s reload"}`.quiet();
  await $`docker stop -t 0 ${net}-db`.quiet();
  await Bun.sleep(500);
  await look(first.id);
  expect(await placesOf("side")).toBeUndefined();
  expect(await placesOf("side-2")).toEqual([`${range}.15:443`]);
  expect(await placesOf("db")).toEqual([`${range}.13:5432`]);
  // A month later it is still not there.
  const [db] = (await all()).filter(({ name }) => name === "db");
  await server.services.system
    .update(certificatePlaces)
    .set({ lastSeenAt: sql`now() - interval '31 days'` })
    .where(eq(certificatePlaces.certificateId, db!.id));
  await look(first.id);
  expect(await placesOf("db")).toBeUndefined();
  planted.delete("side");
}, 90_000);

test("a certificate from here is recognised, and an old version that is still in use shows", async () => {
  await started(boss, ["corp"]);
  const { certificate: own } = await boss.call(certificates.create, {
    ...at,
    body: { profile: "default", names: ["own.corp"] },
  });
  const files = await boss.call(certificates.files, { ...at, certificate: own!.id, body: {} });
  writeFileSync(join(folder, "own.pem"), files.certificate + files.chain);
  writeFileSync(join(folder, "own.key"), files.key!, { mode: 0o644 });
  await web("own", 16, http(site("listen 443 ssl;", "own")));
  await boss.call(certificates.renew, { ...at, certificate: own!.id, body: {} });
  await until(async () => (await $`docker logs ${net}-own`.nothrow().quiet()).exitCode === 0);
  await Bun.sleep(500);
  await look(first.id);
  const now = await boss.call(certificates.get, { ...at, certificate: own!.id });
  expect(now).toMatchObject({ via: "api", version: 2, places: [{ place: `${range}.16:443`, version: 1 }] });
  expect(await placesOf("own.corp")).toHaveLength(1);
}, 60_000);

const connect = (kind: "kubernetes" | "ssh", name: string, settings: object) =>
  boss.call(connections.create, { body: { kind, name, settings: settings as never } });
test("Kubernetes: what is in its Secrets joins what is known already", async () => {
  const kube = await cluster();
  ends.unshift(kube.stop);
  const [www, inner] = [planted.get("www")!, await plant("inner")];
  const [above, extra] = [await plant("above"), await plant("extra")];
  const secret = (name: string, stringData: Record<string, string>, type = "kubernetes.io/tls") => ({
    ...{ apiVersion: "v1", kind: "Secret", metadata: { name, namespace: "default" } },
    ...{ type, stringData },
  });
  const items = [
    secret("web", { "tls.crt": www.pem, "tls.key": www.key }),
    // Behind its own certificate comes the one that signed it.
    secret("inner", { "tls.crt": inner.pem + above.pem, "tls.key": inner.key }),
    secret("other", { "client.crt": extra.pem, note: "nothing" }, "Opaque"),
  ];
  await kube.apply({ apiVersion: "v1", kind: "List", items });
  await kube.kubectl("create", "serviceaccount", "looker");
  await kube.kubectl("create", "clusterrole", "looker", "--verb=list", "--resource=secrets");
  await kube.kubectl(
    "create",
    "clusterrolebinding",
    "looker",
    "--clusterrole=looker",
    "--serviceaccount=default:looker",
  );
  const settings = { url: kube.host, ca: kube.ca, token: await kube.token("looker") };
  const { id: connection } = await connect("kubernetes", "Cluster", settings);
  const search = await make("Cluster", "kubernetes", { connection, namespaces: ["default"] });
  expect(await over(search)).toMatchObject({ problem: null, found: 2, looked: 2, through: { name: "Cluster" } });
  expect(await placesOf("www")).toContain("default/web");
  expect(await placesOf("inner")).toEqual(["default/inner"]);
  expect(await placesOf("above")).toBeUndefined();
  expect(await placesOf("extra")).toBeUndefined();

  const everything = { connection, namespaces: ["default"], everySecret: true };
  await boss.call(certificateSearches.update, { ...at, search: search.id, body: { settings: everything } });
  await over(await listed(search.id));
  expect(await placesOf("extra")).toEqual(["default/other/client.crt"]);
  // Deleted there means gone here. What is elsewhere, too, stays.
  await kube.kubectl("delete", "secret", "inner", "web");
  await look(search.id);
  expect(await placesOf("inner")).toBeUndefined();
  expect(await placesOf("www")).toEqual([`${range}.10:443`, `${range}.11:443`, `${range}.11:8443`]);
  // A cluster that says no changes nothing, and the reason is there to read.
  await kube.kubectl("delete", "clusterrolebinding", "looker");
  const no = await look(search.id);
  expect(no.problem).toContain("may not read Secrets in default");
  expect(await placesOf("extra")).toEqual(["default/other/client.crt"]);
  expect((await refused(boss.call(connections.delete, { connection }))).code).toBe("in_use");
}, 120_000);

test("a server: files in every form, without the ones that it only trusts, and never a private key", async () => {
  const home = await container("linuxserver/openssh-server:latest", {
    port: 2222,
    env: { USER_NAME: "looker", USER_PASSWORD: "look-look", PASSWORD_ACCESS: "true" },
    args: ["-v", `${folder}:/plant:ro`],
    ready: async (_, id) =>
      (await $`docker exec ${id} sh -c ${"test -f /config/sshd.pid && nc -z 127.0.0.1 2222"}`.quiet().nothrow())
        .exitCode === 0,
  });
  ends.unshift(home.stop);
  for (const name of ["file", "both", "binary", "odd", "live"]) await plant(name);
  await plant("signer", { more: ["-addext", "keyUsage=critical,keyCertSign"] });
  await plant("gone", { days: 60 });
  await $`openssl x509 -in ${folder}/binary.pem -outform der -out ${folder}/binary.der`.quiet();
  await home.run(
    "sh",
    "-c",
    `set -e; mkdir -p /srv/tls /etc/letsencrypt/live/live /etc/letsencrypt/archive/live /opt/closed /usr/local/share/ca-certificates
     cp /plant/file.pem /srv/tls/site.crt; cat /plant/both.key /plant/both.pem /plant/www.pem > /srv/tls/all.pem
     cp /plant/binary.der /srv/tls/binary.cer
     cp /plant/odd.pem "/srv/tls/o'brien and co.pem"
     cp /plant/gone.pem /etc/letsencrypt/archive/live/cert1.pem; cp /plant/live.pem /etc/letsencrypt/archive/live/cert2.pem
     ln -s ../../archive/live/cert2.pem /etc/letsencrypt/live/live/cert.pem
     cp /plant/gone.pem /usr/local/share/ca-certificates/trusted.crt
     printf 'no certificate' > /srv/tls/empty.pem; chmod 700 /opt/closed`,
  );
  const [at_, port] = home.address.split(":");
  const { id: connection } = await connect("ssh", "Web server", {
    ...{ host: at_, port: Number(port), user: "looker", password: "look-look" },
  });
  const search = await make("Web server", "server", { connection });
  const done = await over(search);
  expect(done.problem).toBe("looker may not look into every folder.");
  const lie = ["/srv/tls/all.pem", "/srv/tls/site.crt", "/srv/tls/binary.cer", "/srv/tls/o'brien and co.pem"];
  expect(await placesOf("both")).toEqual([lie[0]!]);
  expect(await placesOf("file")).toEqual([lie[1]!]);
  expect(await placesOf("binary")).toEqual([lie[2]!]);
  expect(await placesOf("odd")).toEqual([lie[3]!]);
  expect(await placesOf("live")).toEqual(["/etc/letsencrypt/live/live/cert.pem"]);
  expect(await placesOf("www")).toContain(lie[0]!);
  expect(await placesOf("gone")).toBeUndefined();
  const stored = await server.services.system.execute(sql`select certificate, chain from certificate_versions`);
  expect(JSON.stringify(stored.rows)).not.toContain("PRIVATE KEY");
}, 90_000);

test("a network that only a gateway reaches is looked at from inside", async () => {
  server.config.HIRZ_ALLOW_PRIVATE_TARGETS = false;
  const made = await boss.call(gateways.create, { body: { name: "Rack" } });
  const child = commandLine(server.url).start(["gateway", "--name", "rack-1", "--allow", `${range}.0/28:443`], {
    HIRZ_GATEWAY_TOKEN: made.token,
  });
  try {
    await until(async () => (await boss.call(gateways.list)).items[0]?.instances.some(({ online }) => online), 20);
    expect((await refused(make("Direct", "network", { targets: [`${range}.0/28`] }))).message).toContain(
      "through a gateway",
    );
    const direct = await make("Direct", "network", { targets: [`${range}.10`] });
    expect((await over(direct)).problem).toContain("inside a private network");
    const inside = await make("Inside", "network", { targets: [`${range}.0/28`], gateway: made.id });
    expect(await over(inside)).toMatchObject({ problem: null, through: { kind: "gateway", name: "Rack" }, found: 1 });
    expect(await placesOf("www")).toContain(`${range}.10:443`);
    // Everything that it may not reach is no certificate, and says so.
    const other = await make("Elsewhere", "network", { targets: [`${range}.40`], gateway: made.id });
    expect((await over(other)).problem).toContain("does not allow");
    child.kill("SIGTERM");
    await child.exited;
    const gone = await look(inside.id);
    expect(gone.problem).toContain("Rack is offline");
    expect(gone.found).toBe(1);
  } finally {
    child.kill("SIGKILL");
    server.config.HIRZ_ALLOW_PRIVATE_TARGETS = true;
  }
}, 90_000);

test("limits, rights, times, and what is deleted with a search", async () => {
  const problems: [string[], string][] = [
    [["10.0.0.0/8"], "may look at 20000"],
    [["::/64"], "IPv6"],
    [["10.0.0.9-10.0.0.2"], "not a range"],
    [["two words"], "not a name"],
    [["a.corp:99999"], "no port"],
  ];
  for (const [targets, words] of problems) {
    const { details } = await refused(make("Wrong", "network", { targets }));
    expect(JSON.stringify(details)).toContain(words);
  }
  expect((await refused(make("Office", "network", { targets: ["a.corp"] }))).code).toBe("already_exists");
  const adam = await invite(server, boss, "Adam");
  await boss.call(contract.projects.grant, {
    ...at,
    body: { principal: { kind: "user", id: adam.person.id }, role: "viewer" },
  });
  expect((await refused(adam.call(certificateSearches.run, { ...at, search: first.id }))).status).toBe(403);

  // With hours it comes by itself, once, also when two workers want to.
  const hourly = await boss.call(certificateSearches.update, { ...at, search: first.id, body: { everyHours: 1 } });
  expect(hourly.nextRunAt).not.toBeNull();
  const { system } = server.services;
  await system.update(searchRows).set({ nextRunAt: sql`now()` }).where(eq(searchRows.id, first.id));
  const began = Date.now();
  await Promise.all([runSearch(server.services, first), runSearch(server.services, first)]);
  const now = await over(hourly);
  expect(Date.parse(now.nextRunAt!) - Date.parse(now.lastRunAt!)).toBeCloseTo(3_600_000, -4);
  const runs = (await boss.call(contract.audit.list, { query: { action: "certificateSearches.run", limit: 200 } }))
    .items;
  const mine = runs.filter(({ at: time, target }) => target === "Office" && Date.parse(time) >= began);
  expect(mine).toHaveLength(1);

  const before = await all();
  for (const { id } of (await boss.call(certificateSearches.list, at)).items)
    await boss.call(certificateSearches.delete, { ...at, search: id });
  const left = await all();
  expect(before.length).toBeGreaterThan(5);
  // Those from here stay, without a place.
  expect(left.map(({ name, places }) => [name, places])).toEqual([["own.corp", []]]);
}, 90_000);
