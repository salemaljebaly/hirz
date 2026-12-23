import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Makes the keys of a new installation in a cluster, in one Secret. What
 * exists is never touched. The names are given by the chart:
 *
 *   bun server/cluster-keys.js <secret> <host of the database>
 */
const [name, database] = process.argv.slice(2);
if (!name || !database) throw new Error("Give the name of the Secret and the host of the database.");
const own = (file: string) => readFileSync(`/var/run/secrets/kubernetes.io/serviceaccount/${file}`, "utf8");
const namespace = own("namespace");
const secrets = `https://kubernetes.default.svc/api/v1/namespaces/${namespace}/secrets`;
type Secret = { data?: Record<string, string> };

async function ask(method: string, url: string, body?: object) {
  const answer = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${own("token")}`, "content-type": "application/json" },
    tls: { ca: own("ca.crt") },
    signal: AbortSignal.timeout(20_000),
    ...(body && { body: JSON.stringify(body) }),
  });
  // Neither of these is a fault: there is none yet, or somebody else was a moment earlier.
  if (answer.ok || answer.status === 404 || answer.status === 409) return answer;
  throw new Error(`Kubernetes answers ${answer.status} to ${method} secrets/${name}.`);
}

for (;;) {
  const found = await ask("GET", `${secrets}/${name}`);
  const before = found.ok ? ((await found.json()) as Secret) : undefined;
  const data = { ...before?.data };
  const have = (key: string) => data[key] && Buffer.from(data[key], "base64").toString();
  const make = (key: string, value = randomBytes(32).toString("hex")) => {
    if (!have(key)) data[key] = Buffer.from(value).toString("base64");
  };
  for (const key of ["root-key", "session-secret", "proxy-secret"]) make(key);
  for (const key of ["database-password", "database-admin-password", "database-standby-password"]) make(key);
  make("database-url", `postgres://hirz:${have("database-password")}@${database}:5432/hirz`);
  if (Object.keys(data).length === Object.keys(before?.data ?? {}).length) break;
  const secret = { apiVersion: "v1", kind: "Secret", metadata: { name }, type: "Opaque", ...before, data };
  const written = await (before ? ask("PUT", `${secrets}/${name}`, secret) : ask("POST", secrets, secret));
  if (written.ok) break;
}
console.info(`The keys are in the Secret ${name}.`);
