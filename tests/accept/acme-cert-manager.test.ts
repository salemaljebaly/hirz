import { afterAll, beforeAll, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { acmeSamples } from "../../apps/web/lib/client-samples";
import { at, certificateServer, openssl, started } from "../support/certificates";
import { until } from "../support/cli";
import { cluster } from "../support/emulators";
import { runGuide } from "../support/guide";
import { nameServer } from "../support/names";
import { certManager } from "../support/programs";
import { scratch } from "../support/scratch";

const { certificateClients, certificateProfiles, certificates } = contract;
let server: Awaited<ReturnType<typeof certificateServer>>["server"];
let boss: Awaited<ReturnType<typeof certificateServer>>["boss"];
let names: Awaited<ReturnType<typeof nameServer>>;
let kubernetes: Awaited<ReturnType<typeof cluster>>;
let controller: Bun.Subprocess;
let root: string;
beforeAll(async () => {
  const [made, program] = await Promise.all([certificateServer(), certManager()]);
  ({ server, boss } = made);
  names = await nameServer({});
  server.config.HIRZ_NAME_SERVERS = [names.address];
  const { root: top } = await started(boss, ["shop.internal"]);
  root = (await boss.call(contract.authorities.get, { ...at, authority: top.id })).versions[0]!.certificate!;

  kubernetes = await cluster();
  const definitions = [...new Bun.Glob("*.yaml").scanSync({ cwd: program.crds, absolute: true })];
  const texts = await Promise.all(definitions.map((path) => Bun.file(path).text()));
  await kubernetes.apply(texts.join("\n---\n"));
  await kubernetes.kubectl("create", "namespace", "cert-manager");
  await kubernetes.kubectl("wait", "--for=condition=Established", "crd", "--all", "--timeout=30s");
  const config = join(scratch("hirz-cert-manager"), "kubeconfig");
  const text = await kubernetes.run("cat", "/etc/rancher/k3s/k3s.yaml");
  writeFileSync(config, text.replace("https://127.0.0.1:6443", kubernetes.host), { mode: 0o600 });
  const resolver = [`--dns01-recursive-nameservers=${names.address}`, "--dns01-recursive-nameservers-only"];
  const flags = [
    "--leader-elect=false",
    // As its chart sets it.
    "--cluster-resource-namespace=cert-manager",
    "--metrics-listen-address=127.0.0.1:0",
  ];
  controller = Bun.spawn([program.binary, `--kubeconfig=${config}`, ...flags, ...resolver], {
    stdout: "ignore",
    stderr: "ignore",
  });
}, 240_000);
afterAll(async () => {
  controller?.kill();
  await Promise.all([kubernetes?.stop(), names?.stop(), server?.stop()]);
}, 60_000);

const secret = async (name: string) => {
  const found = await kubernetes.kubectl("get", "secret", name, "-o", "json", "--ignore-not-found");
  if (!found) return;
  const data = JSON.parse(found).data as Record<string, string>;
  return data["tls.crt"] && Buffer.from(data["tls.crt"], "base64").toString();
};
const versionsOf = async (name: string) =>
  (await boss.call(certificates.list, { ...at, query: { search: name } })).items.map((one) => one.version);
/** What `cmctl renew` does. */
const renew = (name: string) => {
  const conditions = [
    { type: "Issuing", status: "True", reason: "ManuallyTriggered", lastTransitionTime: new Date().toISOString() },
  ];
  const patch = JSON.stringify({ status: { conditions } });
  return kubernetes.kubectl("patch", "certificate", name, "--subresource=status", "--type=merge", "-p", patch);
};

async function got(name: string, host: string, seconds: number, not?: string) {
  const pem = await until(async () => {
    const now = await secret(`${name}-tls`);
    return now && now !== not ? now : undefined;
  }, seconds);
  expect(await openssl({ certificate: pem, chain: pem + root })).toBe("OK");
  expect(new X509Certificate(pem).subjectAltName).toBe(`DNS:${host}`);
  expect(await versionsOf(host)).toEqual([not ? 2 : 1]);
  await kubernetes.kubectl("wait", "--for=condition=Ready", `certificate/${name}`, "--timeout=30s");
  return pem;
}

test.concurrent("cert-manager gets a certificate and renews it with what the screen shows", async () => {
  const made = await boss.call(certificateClients.create, {
    ...at,
    body: { name: "cluster", kind: "acme", profile: "default" },
  });
  const page = "docs/certificate-programs.md";
  const kubectl = `docker exec -i ${kubernetes.id} kubectl`;
  await runGuide(page, {
    part: "Kubernetes",
    programs: { kubectl: `[ "$1" = apply ] && exec ${kubectl} apply -f - < "$3"\nexec ${kubectl} "$@"` },
    replace: {
      ...{
        "https://hirz.example.com/acme/…/directory": made.address,
        KEY_ID: made.user,
        "key: KEY": `key: ${made.secret}`,
      },
    },
  });
  const text = readFileSync(join(import.meta.dir, "../..", page), "utf8");
  const facts = { address: "https://hirz.example.com/acme/…/directory", user: "KEY_ID", secret: "KEY" };
  expect(text).toContain(acmeSamples.kubernetes({ ...facts, name: "shop.internal" }));
  const first = await got("shop", "shop.internal", 60);
  await renew("shop");
  await got("shop", "shop.internal", 60, first);
}, 150_000);

test.concurrent("cert-manager proves a name with a star over DNS", async () => {
  await boss.call(certificateProfiles.update, { ...at, profile: "default", body: { wildcards: true } });
  const made = await boss.call(certificateClients.create, {
    ...at,
    body: { name: "stars", kind: "acme", profile: "default", prove: true },
  });
  const solver = JSON.stringify({ dns01: { rfc2136: { nameserver: names.address } } });
  const yaml = acmeSamples
    .kubernetes({ ...made, name: '"*.shop.internal"' })
    .replace("- http01: { ingress: {} }", `- ${solver}`)
    .replaceAll("name: hirz", "name: stars")
    .replaceAll("name: shop", "name: stars")
    .replace("secretName: shop-tls", "secretName: stars-tls");
  await kubernetes.apply(yaml);
  // It waits a whole minute by itself after it has written its record.
  await got("stars", "*.shop.internal", 110);
}, 150_000);
