import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const pebbleVersion = "2.10.3";
const pebbleHash = "7e33cf3e426b67e9e647c44e8cc91683caa8ab331f7a99e5e27fcee291c4c7e2";
/** The test server of Let's Encrypt. It asks a machine back on port 80 before it signs. */
export async function pebble(
  folder: string,
  here: string,
  names: string,
  /** Keys that let somebody in. Without one of them nobody gets an account then. */
  knownKeys?: Record<string, string>,
) {
  const cache = join(tmpdir(), `hirz-pebble-${pebbleVersion}`);
  const binary = join(cache, "pebble-linux-amd64/linux/amd64/pebble");
  if (!existsSync(binary)) {
    const url = `https://github.com/letsencrypt/pebble/releases/download/v${pebbleVersion}/pebble-linux-amd64.tar.gz`;
    const archive = Buffer.from(await (await fetch(url)).arrayBuffer());
    if (createHash("sha256").update(archive).digest("hex") !== pebbleHash) throw new Error("This is another Pebble.");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "pebble.tar.gz"), archive);
    await $`tar -xzf ${join(cache, "pebble.tar.gz")} -C ${cache}`.quiet();
    await $`chmod 755 ${binary}`.quiet();
  }
  const [key, certificate] = [join(folder, "acme-key.pem"), join(folder, "acme.pem")];
  await $`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj /CN=authority -addext ${`subjectAltName=IP:${here}`} -keyout ${key} -out ${certificate}`.quiet();
  const [port, manage] = [20_000 + Math.floor(Math.random() * 20_000), 40_000 + Math.floor(Math.random() * 9_000)];
  const settings = {
    listenAddress: `${here}:${port}`,
    managementListenAddress: `${here}:${manage}`,
    certificate,
    privateKey: key,
    httpPort: 80,
    tlsPort: 443,
    ocspResponderURL: "",
    domainBlocklist: ["blocked-domain.example"],
    externalAccountBindingRequired: !!knownKeys,
    ...(knownKeys && { externalAccountMACKeys: knownKeys }),
    profiles: {
      classic: { description: "90 days", validityPeriod: 7_776_000 },
      shortlived: { description: "6 days", validityPeriod: 518_400 },
    },
  };
  writeFileSync(join(folder, "pebble.json"), JSON.stringify({ pebble: settings }));
  const child = Bun.spawn([binary, "-config", join(folder, "pebble.json"), "-dnsserver", names], {
    env: { PEBBLE_VA_NOSLEEP: "1" },
    stdout: Bun.file(join(folder, "pebble.log")),
    stderr: Bun.file(join(folder, "pebble.err")),
  });
  const own = await Bun.file(certificate).text();
  const root = async () => {
    const answer = await fetch(`https://${here}:${manage}/roots/0`, { tls: { ca: own } });
    return answer.text();
  };
  let issuer = "";
  for (let i = 0; !issuer; i++) {
    issuer = await root().catch(() => "");
    if (i > 100) throw new Error(`Pebble did not start: ${await Bun.file(join(folder, "pebble.err")).text()}`);
    await Bun.sleep(50);
  }
  return {
    directory: `https://${here}:${port}/dir`,
    ca: `${own}\n${issuer}`,
    stop: async () => {
      child.kill();
      await child.exited;
    },
  };
}
