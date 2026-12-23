import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $, YAML } from "bun";
import { type CommandLine, signedIn, until } from "../support/cli";
import { downloads } from "../support/downloads";
import { runGuide, samples } from "../support/guide";
import { kindCluster } from "../support/kind";
import { program } from "../support/programs";
import { scratch } from "../support/scratch";
import { type Client, owner, type TestServer, testServer } from "../support/server";

/**
 * A key from here in the two places outside where it is asked for the most: a
 * real cluster made with kind, whose API server encrypts its Secrets with it,
 * and the real cosign, which signs images in a real registry.
 */
const { keys, machines, organizations, projects } = contract;
const project = "shop";
let server: TestServer;
let boss: Client;
let cli: CommandLine;
let installer: Awaited<ReturnType<typeof downloads>>;

beforeAll(async () => {
  [server, installer] = await Promise.all([testServer(), downloads()]);
  boss = await owner(server);
  cli = await signedIn(server, boss);
}, 60_000);
afterAll(async () => {
  installer?.stop();
  await server?.stop();
}, 60_000);

describe("a cluster keeps its Secrets encrypted with our key", () => {
  const page = "docs/cluster-keys.md";
  const folder = scratch("hirz-cluster-keys");
  const manifest = "/etc/kubernetes/manifests/kube-apiserver.yaml";
  let cluster: Awaited<ReturnType<typeof kindCluster>>;

  /** What is in etcd, which is what somebody with a backup of it has. */
  const stored = (name: string) => {
    const pki = "/etc/kubernetes/pki/etcd";
    const etcdctl = `etcdctl --cacert ${pki}/ca.crt --cert ${pki}/server.crt --key ${pki}/server.key`;
    return cluster.sh(
      `crictl exec "$(crictl ps -q --name etcd)" ${etcdctl} get /registry/secrets/default/${name} --print-value-only`,
    );
  };
  const read = async (name: string) =>
    Buffer.from(await cluster.kubectl(`get secret ${name} -o jsonpath={.data.word}`), "base64").toString();
  const make = (name: string, word: string) =>
    cluster.kubectl(`create secret generic ${name} --from-literal=word=${word}`);
  const running = async () => (await cluster.sh("crictl ps -q --name kube-apiserver")).trim();
  const answers = () =>
    until(
      () =>
        cluster.kubectl("get --raw /readyz").then(
          (said) => said === "ok",
          () => false,
        ),
      90,
    );
  /** Stops the API server. The machine starts another one from the manifest. */
  const startAgain = async () => {
    const old = await running();
    await cluster.sh(`crictl stop ${old}`);
    await until(async () => {
      const now = await running();
      return now && now !== old;
    }, 90);
  };
  /** Runs a part of the page on the machine of the control plane. */
  const follow = async (part: string, replace: Record<string, string> = {}) => {
    // The files of the page go to the machine once, before the first command that needs them.
    const send = `[ ! -d etc ] || { docker cp -q etc/. ${cluster.node}:/etc/ && mv etc "sent-$$"; }`;
    const own = `docker exec -i -e HIRZ_DOWNLOADS ${cluster.node}`;
    await runGuide(page, {
      part,
      folder,
      replace,
      programs: {
        sudo: `${send}\nexec ${own} "$@"`,
        kubectl: `exec ${own} kubectl --kubeconfig /etc/kubernetes/admin.conf "$@"`,
      },
    });
    await $`sh -c ${send}`.cwd(folder).quiet();
  };

  beforeAll(async () => {
    cluster = await kindCluster();
  }, 240_000);
  afterAll(() => cluster?.stop(), 60_000);

  test("after the four steps of the page", async () => {
    await make("before", "older-than-the-key");
    expect(await stored("before")).toContain("older-than-the-key");

    // Step 1, which a person does in the dashboard.
    const aes = { project, body: { kind: "aes-256-gcm" as const } };
    await boss.call(keys.create, { ...aes, body: { ...aes.body, name: "cluster" } });
    await boss.call(keys.create, { ...aes, body: { ...aes.body, name: "other" } });
    const rules = [
      { effect: "allow" as const, actions: ["keys.read", "keys.encrypt", "keys.decrypt"], names: ["cluster"] },
      { effect: "allow" as const, actions: ["project.read"] },
    ];
    await boss.call(organizations.createRole, {
      body: { scope: "project", slug: "control-plane", name: "Control plane", rules },
    });
    const machine = await boss.call(machines.create, { body: { name: "Control plane" } });
    await boss.call(machines.setMethod, { machine: machine.id, kind: "universal", body: {} });
    const { clientId, clientSecret } = await boss.call(machines.createClientSecret, { machine: machine.id, body: {} });
    await boss.call(projects.grant, {
      project,
      body: { principal: { kind: "machine", id: machine.id }, role: "control-plane" },
    });

    await follow("2. Start the program beside the API server", {
      ...installer.replace(cluster.outside),
      "https://hirz.example.com\n": `http://${cluster.outside}:${new URL(server.url).port}\nHIRZ_ALLOW_HTTP=1\n`,
      "<client id>": clientId,
      "<secret>": clientSecret,
    });
    await until(() => cluster.sh("test -S /run/hirz/keys.sock && echo there").catch(() => ""));
    expect((await cluster.sh("stat -c %a /etc/hirz/keys.env")).trim()).toBe("600");

    await follow("3. Tell the API server");
    const add = YAML.parse(samples(page, "yaml").find((text) => text.startsWith("spec:"))!) as Pod;
    const pod = YAML.parse(await cluster.sh(`cat ${manifest}`)) as Pod;
    const [mine, theirs] = [add.spec.containers[0]!, pod.spec.containers[0]!];
    theirs.command.push(...mine.command);
    theirs.volumeMounts.push(...mine.volumeMounts);
    pod.spec.volumes.push(...add.spec.volumes);
    const old = await running();
    await cluster.sh(`cat > /root/new.yaml && mv /root/new.yaml ${manifest}`, JSON.stringify(pod));
    await until(async () => {
      const now = await running();
      return now && now !== old;
    }, 90);
    await answers();

    await make("after", "newer-than-the-key");
    expect(await stored("after")).toStartWith("k8s:enc:kms:v2:hirz:");
    expect(await stored("after")).not.toContain("newer-than-the-key");
    expect(await stored("before")).toContain("older-than-the-key");
    expect([await read("before"), await read("after")]).toEqual(["older-than-the-key", "newer-than-the-key"]);

    await follow("4. Encrypt what is already there");
    expect(await stored("before")).toStartWith("k8s:enc:kms:v2:hirz:");
    expect(await stored("before")).not.toContain("older-than-the-key");
    expect(await read("before")).toBe("older-than-the-key");

    // Our key never came here. What the program can do is in the audit log of its machine.
    const { items } = await boss.call(contract.audit.list, { query: { limit: 50 } });
    expect(items.filter((one) => one.actor.name === "Control plane").map((one) => one.action)).toContain(
      "keys.encrypt",
    );
  }, 300_000);

  test("through a new version, and while Hirz is away", async () => {
    const before = await stored("after");
    const { version } = await boss.call(keys.rotate, { project, key: "cluster", body: {} });
    expect(version).toBe(2);
    // The API server asks about once a minute which version it is.
    await until(async () => {
      await cluster.kubectl("get secret after -o json | kubectl --kubeconfig /etc/kubernetes/admin.conf replace -f -");
      return (await stored("after")).includes("/2");
    }, 100);
    expect(before).toContain("/1");
    expect([await read("before"), await read("after")]).toEqual(["older-than-the-key", "newer-than-the-key"]);

    // The program goes on where it was after a restart, at the same place.
    await cluster.sh("systemctl restart hirz-keys");
    await until(() => cluster.sh("test -S /run/hirz/keys.sock && echo there").catch(() => ""));
    await startAgain();
    await answers();
    expect([await read("before"), await read("after")]).toEqual(["older-than-the-key", "newer-than-the-key"]);

    // Without the program a cluster that runs goes on.
    await cluster.sh("systemctl stop hirz-keys");
    await make("alone", "made-without-hirz");
    expect(await read("alone")).toBe("made-without-hirz");
    expect(await stored("alone")).not.toContain("made-without-hirz");
    await cluster.sh("systemctl start hirz-keys");
  }, 300_000);

  test("and cannot read them any more after the key was turned off", async () => {
    await boss.call(keys.update, { project, key: "cluster", body: { state: "off" } });
    await startAgain();
    const refused = await until(
      () =>
        cluster.kubectl("get secret after -o name").then(
          () => false as const,
          (error) => String(error).includes("not transformable"),
        ),
      90,
    );
    expect(refused).toBe(true);
    expect(await cluster.sh("journalctl -u hirz-keys -o cat")).toContain("The key cluster is turned off");
    await boss.call(keys.update, { project, key: "cluster", body: { state: "on" } });
    await until(
      () =>
        read("after").then(
          (word) => word === "newer-than-the-key",
          () => false,
        ),
      120,
    );
  }, 300_000);
});
type Pod = {
  spec: { containers: { command: string[]; volumeMounts: object[] }[]; volumes: object[] };
};

describe("cosign signs images with a key that stays here", () => {
  const folder = scratch("hirz-cosign");
  let registry: { id: string; at: string };
  let path: string;

  /** An image of one file, sent to the registry. */
  const image = async (name: string, says: string) => {
    await Bun.write(join(folder, "Dockerfile"), `FROM scratch\nLABEL says=${says}\nCOPY Dockerfile /\n`);
    await $`docker build -q -t ${registry.at}/${name} ${folder} && docker push -q ${registry.at}/${name}`.quiet();
    await $`docker rmi ${registry.at}/${name}`.quiet();
  };
  /** There is no public log here, so the signatures are not written into one. */
  const quiet = `case "$1" in
  sign) shift; set -- sign --use-signing-config=false --tlog-upload=false "$@" ;;
  verify) shift; set -- verify --insecure-ignore-tlog=true "$@" ;;
esac`;
  const cosign = async (...args: string[]) => {
    const done = await $`sh -c ${`${quiet}\nexec cosign "$@"`} cosign ${args}`
      .cwd(folder)
      .env({ ...cli.env, HIRZ_ALLOW_HTTP: "1", PATH: path })
      .quiet()
      .nothrow();
    return { code: done.exitCode, said: `${done.stdout}${done.stderr}` };
  };

  beforeAll(async () => {
    const [install, url] = Object.entries(installer.replace())[0]!.reverse() as [string, string];
    expect(url).toContain("install.sh");
    const bin = join(folder, "installed");
    await $`sh -c ${`curl -fsSL ${install.replace("HIRZ_DOWNLOADS", `HIRZ_BIN=${bin} HIRZ_DOWNLOADS`)} sh`}`.quiet();
    path = `${bin}:${await program("cosign")}:${process.env.PATH}`;
    const id = (await $`docker run -d -p 127.0.0.1::5000 registry:3`.quiet().text()).trim();
    const [, port] = (await $`docker port ${id} 5000`.quiet().text()).trim().split(":");
    registry = { id, at: `localhost:${port}` };
    await until(() =>
      fetch(`http://${registry.at}/v2/`).then(
        (answer) => answer.ok,
        () => false,
      ),
    );
    await image("shop:1.4.2", "good");
  }, 120_000);
  afterAll(async () => {
    if (registry) await $`docker rm -fv ${registry.id}`.quiet();
  }, 60_000);

  test("with the three commands of the page", async () => {
    const real = `export PATH=${path}\n${quiet}\nexec cosign "$@"`.replace(
      "exec cosign",
      `exec ${await program("cosign")}/cosign`,
    );
    await runGuide("docs/keys.md", {
      part: "Container images",
      folder,
      env: { ...cli.env, HIRZ_ALLOW_HTTP: "1" },
      replace: { "registry.example.com/shop@sha256:9f86d0…": `${registry.at}/shop:1.4.2` },
      programs: { cosign: real },
    });
    const key = await boss.call(keys.get, { project, key: "images" });
    expect(key.kind).toBe("ecdsa-p256");
    const { pem } = await boss.call(keys.publicKey, { project, key: "images", query: {} });
    expect(readFileSync(join(folder, "cosign.pub"), "utf8").trim()).toBe(pem.trim());
    // The same command once more keeps the key.
    expect(await cosign("generate-key-pair", "--kms", "hirz://shop/images")).toMatchObject({ code: 0 });
    expect(readFileSync(join(folder, "cosign.pub"), "utf8").trim()).toBe(pem.trim());
  }, 60_000);

  test("and anybody with the public key can verify, without Hirz", async () => {
    const signed = `${registry.at}/shop:1.4.2`;
    expect(await cosign("verify", "--key", "cosign.pub", signed)).toMatchObject({ code: 0 });
    await image("shop:other", "never-signed");
    expect((await cosign("verify", "--key", "cosign.pub", `${registry.at}/shop:other`)).code).not.toBe(0);
    expect((await cosign("verify", "--key", "hirz://shop/images", `${registry.at}/shop:other`)).code).not.toBe(0);
    await cosign("generate-key-pair", "--kms", "hirz://shop/another");
    for (const wrong of ["cosign.pub", "hirz://shop/another"])
      expect((await cosign("verify", "--key", wrong, signed)).code).not.toBe(0);
  }, 60_000);

  test.each(["rsa-pkcs1-3072", "rsa-pkcs1-4096"] as const)(
    "with a key for %s too",
    async (kind) => {
      await boss.call(keys.create, { project, body: { name: kind, kind } });
      await image(`${kind}:1`, kind);
      const [key, made] = [`hirz://shop/${kind}`, `${registry.at}/${kind}:1`];
      expect(await cosign("sign", "--key", key, made)).toMatchObject({ code: 0 });
      expect(await cosign("verify", "--key", key, made)).toMatchObject({ code: 0 });
    },
    60_000,
  );

  test("and says what is wrong in words", async () => {
    await boss.call(keys.create, { project, body: { name: "ed", kind: "ed25519" } });
    const signed = `${registry.at}/shop:1.4.2`;
    expect((await cosign("sign", "--key", "hirz://shop/ed", signed)).said).toContain(
      "cosign cannot use a key for Ed25519",
    );
    expect((await cosign("sign", "--key", "hirz://shop/missing", signed)).said).toContain("The key was not found.");
    expect((await cosign("sign", "--key", "hirz://a/b/c", signed)).said).toContain("hirz://<project>/<key>");
    await boss.call(keys.update, { project, key: "images", body: { state: "off" } });
    expect((await cosign("sign", "--key", "hirz://shop/images", signed)).code).not.toBe(0);
  }, 60_000);
});
