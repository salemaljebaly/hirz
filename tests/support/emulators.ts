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

/** A real Keycloak with one realm, two people and a group. */
export async function keycloak() {
  const [user, password] = ["admin", "keycloak-admin-password"];
  const server = await container("keycloak/keycloak:latest", {
    port: 8080,
    env: { KC_BOOTSTRAP_ADMIN_USERNAME: user, KC_BOOTSTRAP_ADMIN_PASSWORD: password },
    command: ["start-dev", "--http-enabled=true", "--hostname-strict=false"],
    ready: async (at) => (await fetch(`http://${at}/realms/master`)).ok,
  });
  const realm = `${server.url}/realms/company`;
  const admin = async (method: string, path: string, body?: unknown) => {
    const form = { grant_type: "password", client_id: "admin-cli", username: user, password };
    const signedIn = await fetch(`${server.url}/realms/master/protocol/openid-connect/token`, {
      method: "POST",
      body: new URLSearchParams(form),
    });
    const { access_token } = (await signedIn.json()) as { access_token: string };
    const response = await fetch(`${server.url}/admin/realms${path}`, {
      method,
      headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Keycloak: ${method} ${path} ${response.status} ${await response.text()}`);
    return response;
  };
  const person = (username: string, name: string, groups: string[]) => ({
    username,
    email: `${username}@corp.example`,
    emailVerified: true,
    firstName: name,
    lastName: "Tester",
    enabled: true,
    groups,
    credentials: [{ type: "password", value: `${username}-password-1`, temporary: false }],
  });
  await admin("POST", "", {
    realm: "company",
    enabled: true,
    sslRequired: "none",
    groups: [{ name: "platform" }],
    users: [person("sami", "Sami", ["platform"]), person("lina", "Lina", [])],
  });
  /** Fills the sign-in page in, as a person would, and gives back what the page sends the browser on with. */
  const signIn = async (url: string, name: string) => {
    const jar = new Map<string, string>();
    const go = async (to: string, init: RequestInit = {}) => {
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      const response = await fetch(to, { redirect: "manual", ...init, headers: { ...init.headers, cookie } });
      for (const line of response.headers.getSetCookie()) {
        const [pair = ""] = line.split(";");
        jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
      }
      return response;
    };
    const plain = (text = "") =>
      text
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
        .replaceAll("&quot;", '"')
        .replaceAll("&amp;", "&");
    let page = await go(url);
    while (page.status >= 300 && page.status < 400) page = await go(page.headers.get("location")!);
    const action = plain(/<form[^>]*action="([^"]+)"/.exec(await page.text())?.[1]);
    const form = new URLSearchParams({ username: name, password: `${name}-password-1` });
    const answer = await go(action, { method: "POST", body: form });
    if (answer.status >= 300 && answer.status < 400) return { location: answer.headers.get("location")!, form: {} };
    const html = await answer.text();
    const fields = [...html.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/gi)].map(([, k, v]) => [
      k,
      plain(v),
    ]);
    return { location: plain(/action="([^"]+)"/i.exec(html)?.[1]), form: Object.fromEntries(fields) };
  };
  return { ...server, realm, admin, signIn };
}
