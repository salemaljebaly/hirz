import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { container } from "./container";

/** A real OpenLDAP with two people, one of them in a group. */
export async function directory() {
  const password = "directory-admin-password";
  const salt = Buffer.from("salt");
  const hash = createHash("sha1").update(password).update(salt).digest();
  const server = await container("osixia/openldap:latest", {
    port: 3890,
    env: {
      OPENLDAP_BOOTSTRAP_DATA_ROOT_PASSWORD_HASHED: `{SSHA}${Buffer.concat([hash, salt]).toString("base64")}`,
      OPENLDAP_BOOTSTRAP_DATA_TREE: "true",
    },
    ready: async (_, id) => {
      const bound =
        await $`docker exec ${id} ldapwhoami -x -H ldap://localhost:3890 -D cn=admin,dc=example,dc=org -w ${password}`
          .quiet()
          .nothrow();
      return bound.exitCode === 0;
    },
  });
  const load = async (ldif: string) => {
    const command = ["ldapmodify", "-a", "-x", "-H", "ldap://localhost:3890"];
    const auth = ["-D", "cn=admin,dc=example,dc=org", "-w", password];
    await $`docker exec -i ${server.id} ${command} ${auth} < ${new Response(ldif)}`.quiet();
  };
  const person = (uid: string, name: string, more = "") => `dn: uid=${uid},ou=users,dc=example,dc=org
objectClass: inetOrgPerson
uid: ${uid}
cn: ${name}
sn: ${name}
mail: ${uid}@corp.example
userPassword: ${uid}-password-1
${more}
`;
  await load(`${person("sami", "Sami", "employeeType: service")}
${person("lina", "Lina")}
dn: cn=platform,ou=groups,dc=example,dc=org
objectClass: groupOfMembers
cn: platform
member: uid=sami,ou=users,dc=example,dc=org
`);
  return {
    ...server,
    load,
    settings: {
      url: `ldap://${server.address}`,
      bindDn: "cn=admin,dc=example,dc=org",
      bindPassword: password,
      base: "ou=users,dc=example,dc=org",
    },
  };
}

/** A real Kubernetes API server (k3s without a node to run pods on). */
export async function cluster() {
  const server = await container("rancher/k3s:v1.35.2-k3s1", {
    port: 6443,
    args: ["--privileged"],
    command: [
      "server",
      "--disable-agent",
      "--disable=traefik,servicelb,metrics-server,coredns,local-storage",
      "--tls-san=localhost,127.0.0.1",
      "--kube-apiserver-arg=anonymous-auth=true",
    ],
    ready: async (_, id) =>
      (await $`docker exec ${id} kubectl get serviceaccount default`.quiet().nothrow()).exitCode === 0,
  });
  const kubectl = async (...command: string[]) => (await server.run("kubectl", ...command)).trim();
  return {
    ...server,
    host: `https://${server.address}`,
    ca: await server.run("cat", "/var/lib/rancher/k3s/server/tls/server-ca.crt"),
    kubectl,
    apply: (yaml: string) => $`docker exec -i ${server.id} kubectl apply -f - < ${new Response(yaml)}`.quiet().text(),
    token: (name: string, namespace = "default", audience?: string) =>
      kubectl("create", "token", name, "-n", namespace, ...(audience ? [`--audience=${audience}`] : [])),
  };
}

const spireVersion = "1.14.2";
const spireHash = "28edd141ed6a176f8459cc33af52bc38546bdd647dde1c8fcd2f448ca0c108e8";
/** A real SPIRE server: it makes the identities and publishes the trust bundle. */
export async function spire(trustDomain: string) {
  const cache = join(tmpdir(), `hirz-spire-${spireVersion}`);
  const binary = join(cache, `spire-${spireVersion}/bin/spire-server`);
  if (!existsSync(binary)) {
    const url = `https://github.com/spiffe/spire/releases/download/v${spireVersion}/spire-${spireVersion}-linux-amd64-musl.tar.gz`;
    const archive = Buffer.from(await (await fetch(url)).arrayBuffer());
    if (createHash("sha256").update(archive).digest("hex") !== spireHash) throw new Error("This is another SPIRE.");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "spire.tar.gz"), archive);
    await $`tar xzf spire.tar.gz`.cwd(cache).quiet();
  }
  const folder = mkdtempSync(join(tmpdir(), "spire-"));
  const socket = join(folder, "api.sock");
  const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = free;
  free.stop(true);
  writeFileSync(
    join(folder, "server.conf"),
    `server { bind_address = "127.0.0.1" bind_port = "${port}" trust_domain = "${trustDomain}" data_dir = "${folder}" socket_path = "${socket}" log_level = "ERROR" }
plugins {
  DataStore "sql" { plugin_data { database_type = "sqlite3" connection_string = "${folder}/data.sqlite3" } }
  NodeAttestor "join_token" { plugin_data {} }
  KeyManager "memory" { plugin_data {} }
}`,
  );
  const server = Bun.spawn([binary, "run", "-config", join(folder, "server.conf")], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const run = async (...command: string[]) => {
    const done = await $`${binary} ${command} -socketPath ${socket}`.quiet().nothrow();
    if (done.exitCode) throw new Error(done.stderr.toString() || done.stdout.toString());
    return done.stdout.toString().trim();
  };
  for (let i = 0; !(await run("healthcheck").catch(() => "")); i++) {
    if (i > 100) throw new Error("SPIRE did not start.");
    await Bun.sleep(100);
  }
  return {
    bundle: await run("bundle", "show", "-format", "spiffe"),
    token: (id: string, audience: string, ttl = "5m") =>
      run("jwt", "mint", "-spiffeID", id, "-audience", audience, "-ttl", ttl),
    stop: async () => {
      server.kill();
      await server.exited;
    },
  };
}
