import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { container } from "./container";
import { scratch } from "./scratch";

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

export const kubernetesImage = "rancher/k3s:v1.35.2-k3s1";
const sans = "--tls-san=localhost,127.0.0.1";
const withoutExtras = "--disable=traefik,servicelb,metrics-server";
/** The image that answers questions for names. It is there only when a test brings it. */
export const nameServer = "rancher/mirrored-coredns-coredns:1.14.1";
/** The ones that make volumes on the disk of the node. */
export const provisioner = ["rancher/local-path-provisioner:v0.0.34", "rancher/mirrored-library-busybox:1.37.0"];
// A machine for tests is often nearly full. Pods that are thrown out for that would look like a mistake of ours.
const littleSpace = "--kubelet-arg=eviction-hard=nodefs.available<500Mi,imagefs.available<500Mi";
async function k3s(args: string[], command: string[], images: string[] = []) {
  const server = await container(kubernetesImage, {
    port: 6443,
    args: ["--privileged", "--entrypoint", "sh", ...args],
    // On a machine of its own mounts are always shared. A storage driver needs that.
    command: [
      "-c",
      'mount --make-rshared / && exec k3s server "$@"',
      "k3s",
      withoutExtras +
        (images.includes(nameServer) ? "" : ",coredns") +
        (images.includes(provisioner[0]!) ? "" : ",local-storage"),
      littleSpace,
      sans,
      ...command,
    ],
    ready: async (_, id) =>
      (await $`docker exec ${id} kubectl get serviceaccount default`.quiet().nothrow()).exitCode === 0,
  });
  const kubectl = async (...command: string[]) => {
    const done = await $`docker exec ${server.id} kubectl ${command}`.quiet().nothrow();
    if (done.exitCode) throw new Error(done.stderr.toString() || done.stdout.toString());
    return done.stdout.toString().trim();
  };
  return {
    ...server,
    host: `https://${server.address}`,
    ca: await server.run("cat", "/var/lib/rancher/k3s/server/tls/server-ca.crt"),
    kubectl,
    apply: async (yaml: string | object) => {
      const text = typeof yaml === "string" ? yaml : JSON.stringify(yaml);
      const done = await $`docker exec -i ${server.id} kubectl apply -f - < ${new Response(text)}`.quiet().nothrow();
      if (done.exitCode) throw new Error(done.stderr.toString());
    },
    token: (name: string, namespace = "default", audience?: string) =>
      kubectl("create", "token", name, "-n", namespace, ...(audience ? [`--audience=${audience}`] : [])),
  };
}
/** A real Kubernetes API server (k3s without a node to run pods on). */
export const cluster = () => k3s([], ["--disable-agent", "--kube-apiserver-arg=anonymous-auth=true"]);

/** The same with a node, so pods really run. The images are ours, straight from this machine. */
export async function clusterWithNode(images: string[], args: string[] = []) {
  const folder = scratch("hirz-cluster");
  // The other settings are for a node that runs inside a container itself.
  writeFileSync(
    join(folder, "score.toml"),
    `version = 3\n[plugins.'io.containerd.cri.v1.runtime']\nrestrict_oom_score_adj = true\n`,
  );
  writeFileSync(join(folder, "config.tmpl"), `imports = ["/etc/score.toml"]\n{{ template "base" . }}`);
  const all = ["rancher/mirrored-pause:3.6", ...images];
  await $`docker save --platform linux/amd64 ${all} -o ${join(folder, "images.tar")}`.quiet();
  const state = "/var/lib/rancher/k3s/agent";
  const mounts = [
    [join(folder, "score.toml"), "/etc/score.toml"],
    [join(folder, "config.tmpl"), `${state}/etc/containerd/config-v3.toml.tmpl`],
    [join(folder, "images.tar"), `${state}/images/images.tar`],
  ].flatMap(([from, to]) => ["-v", `${from}:${to}:ro`]);
  const node = ["fail-cgroupv1=false", "cgroups-per-qos=false", "enforce-node-allocatable="];
  const made = await k3s(
    ["--cgroupns=host", ...mounts, ...args],
    ["--snapshotter=overlayfs", ...node.map((setting) => `--kubelet-arg=${setting}`)],
    images,
  );
  await made.kubectl("wait", "--for=create", "node", "--all", "--timeout=60s").catch(() => {});
  await made.kubectl("wait", "--for=condition=Ready", "node", "--all", "--timeout=90s");
  // Where a pod reaches what listens on this machine.
  const gateway = await $`docker network inspect bridge -f ${"{{(index .IPAM.Config 0).Gateway}}"}`.quiet().text();
  return {
    ...made,
    outside: gateway.trim(),
    /** A `helm` for a guide, which works on this cluster. */
    async helm() {
      const config = join(folder, "kubeconfig");
      const text = await made.run("cat", "/etc/rancher/k3s/k3s.yaml");
      writeFileSync(config, text.replace("https://127.0.0.1:6443", made.host), { mode: 0o600 });
      return `exec ${process.env.HELM ?? Bun.which("helm")} --kubeconfig ${config} "$@"`;
    },
  };
}

/** Builds one of our images the way `docker build` does for everybody. */
export async function ownImage(target: string) {
  const tag = `hirz/${target}:test`;
  const { HTTPS_PROXY: proxy, NODE_EXTRA_CA_CERTS: ca } = process.env;
  const more = [
    ...(proxy ? ["--build-arg", `HTTPS_PROXY=${proxy}`] : []),
    ...(ca ? ["--secret", `id=ca,src=${ca}`] : []),
  ];
  await $`docker build --network host ${more} --target ${target} -t ${tag} .`
    .cwd(join(import.meta.dir, "../.."))
    .quiet();
  return tag;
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
  const folder = scratch("spire");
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
