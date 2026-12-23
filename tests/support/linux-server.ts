import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { files } from "../../tools/release";
import { until } from "./cli";
import { ownImage } from "./emulators";
import { runGuide } from "./guide";
import { scratch } from "./scratch";

/**
 * A small internet for tests: servers with systemd and an address of their
 * own, a registry with our images, the page of the releases, an authority for
 * certificates that asks back like the real one, and a storage like S3.
 */
export async function internet(range: "198.18.7" | "198.51.100" | "203.0.113" = "203.0.113") {
  // These addresses are on this machine, not behind the proxy it may have.
  for (const name of ["NO_PROXY", "no_proxy"]) process.env[name] = `${process.env[name] ?? ""},${range}.0/24`;
  const folder = scratch("hirz-internet");
  const net = `hirz-net-${Math.floor(Math.random() * 1e6)}`;
  // Not one of the private ranges, because an installation looks for a public address. The three are kept free for examples.
  await $`docker network create ${net} --subnet ${`${range}.0/24`}`.quiet();
  const here = `${range}.1`;
  const ends: (() => unknown)[] = [() => $`docker network rm ${net}`.quiet().nothrow().text()];
  const run = async (name: string, ip: string, args: string[], image: string, command: string[] = []) => {
    const id = (
      await $`docker run -d --network ${net} --ip ${ip} --name ${net}-${name} ${args} ${image} ${command}`
        .quiet()
        .text()
    ).trim();
    ends.unshift(() => $`docker rm -fv ${id}`.quiet().nothrow().text());
    return id;
  };
  const stop = async () => {
    for (const end of ends) await end();
  };
  try {
    // A machine that reaches the internet through a proxy lends it to the servers.
    let proxy: string | undefined;
    if (process.env.HTTPS_PROXY) {
      const to = new URL(process.env.HTTPS_PROXY);
      const door = createServer((socket) => {
        const beyond = connect(Number(to.port), to.hostname);
        for (const side of [socket, beyond]) side.on("error", () => side.destroy());
        socket.pipe(beyond).pipe(socket);
      });
      await new Promise<void>((done) => door.listen(0, here, done));
      proxy = `http://${here}:${(door.address() as AddressInfo).port}`;
      ends.unshift(() => door.close());
    }

    const registry = `${range}.5:5000`;
    await run("registry", `${range}.5`, ["-p", "127.0.0.1::5000"], "registry:3");
    const at = (await $`docker port ${net}-registry 5000`.quiet().text()).trim();
    await until(
      () =>
        fetch(`http://${at}/v2/`).then(
          (answer) => answer.ok,
          () => false,
        ),
      30,
    );
    /** Sends an image there and tells its digest, by which a release asks for it. */
    const push = async (image: string, name: string, version: string) => {
      const as = `${at}/${name}:${version}`;
      await $`docker tag ${image} ${as} && docker push -q ${as} && docker rmi ${as}`.quiet();
      const accept = "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, */*";
      const found = await fetch(`http://${at}/v2/${name}/manifests/${version}`, {
        method: "HEAD",
        headers: { accept },
      });
      return found.headers.get("docker-content-digest")!;
    };
    const targets = ["server", "web", "tools"];
    const built = await Promise.all(targets.map(ownImage));
    /** With a Dockerfile in place of one image, for a version that is broken. */
    const publish = async (version: string, instead: Record<string, string> = {}) => {
      const digests: Record<string, string> = {};
      for (const [i, target] of targets.entries()) {
        const file = instead[target];
        const image = file ? (await $`docker build -q -f ${file} ${folder}`.quiet().text()).trim() : built[i]!;
        digests[target] = await push(image, `hirz/${target}`, version);
      }
      await files(join(folder, "releases", version), version, digests);
    };
    // What comes from Docker Hub is asked for by its digest, so it has to be the same bytes. This passes it on and keeps it.
    // Version 3 asks a proxy for the address and not for the name, which a proxy that allows names refuses.
    const hub = `${range}.4:5000`;
    const ca = process.env.NODE_EXTRA_CA_CERTS;
    const way = [
      ...["-v", "hirz-test-hub:/var/lib/registry", "-e", "REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io"],
      ...(proxy ? ["-e", `HTTPS_PROXY=${proxy}`] : []),
      ...(ca ? ["-v", `${ca}:/ca.crt:ro`, "-e", "SSL_CERT_FILE=/ca.crt"] : []),
    ];
    await run("hub", `${range}.4`, way, "registry:2");

    mkdirSync(join(folder, "releases"));
    let latest = "";
    const page = Bun.serve({
      hostname: here,
      port: 0,
      fetch: (request) => {
        const [, version, name] = new URL(request.url).pathname.split("/");
        const file = Bun.file(join(folder, "releases", version === "latest" ? latest : version!, name!));
        return file.exists().then((there) => (there ? new Response(file) : new Response(null, { status: 404 })));
      },
    });
    ends.unshift(() => page.stop(true));

    const names = await nameServer(here);
    ends.unshift(names.stop);
    const authority = await pebble(folder, here, names.address);
    ends.unshift(authority.stop);
    await run("storage", `${range}.6`, [], "motoserver/moto:latest", ["-p", "80"]);

    const servers = new Map<string, string>();
    async function server(ip: string, distribution = "ubuntu:26.04", domain?: string) {
      if (domain) names.known.set(domain, ip);
      const image = await machineImage(distribution, { proxy, registry, hub });
      const id = await run(
        `server-${ip.split(".")[3]}`,
        ip,
        [
          ...["--privileged", "--cgroupns=private", "--tmpfs", "/run", "--tmpfs", "/run/lock"],
          ...["-v", "/var/lib/docker", "-v", "/var/lib/containerd", "--stop-signal=SIGRTMIN+3"],
          ...(domain ? ["--add-host", `${domain}:${ip}`] : []),
        ],
        image,
      );
      servers.set(ip, id);
      const sh = async (script: string, env: Record<string, string> = {}, input = "") => {
        const given = Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
        const done = await $`docker exec -i ${given} ${id} sh -c ${script} < ${new Response(input)}`.quiet().nothrow();
        const [out, wrong] = [done.stdout.toString(), done.stderr.toString()];
        if (done.exitCode) throw new Error(`${script.slice(0, 200)} ended with ${done.exitCode}:\n${out}\n${wrong}`);
        return out;
      };
      await sh("until systemctl is-system-running 2>/dev/null | grep -qE 'running|degraded'; do sleep 0.2; done");
      await $`docker exec -i ${id} sh -c ${"cat > /usr/local/share/ca-certificates/test.crt && update-ca-certificates"} < ${new Response(authority.ca)}`.quiet();
      // The door trusts what the machine trusts, the way somebody with an authority of their own would do it.
      const trust = "/etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro";
      await sh(
        "mkdir -p /opt/hirz && cat > /opt/hirz/compose.override.yaml",
        {},
        JSON.stringify({ services: { https: { volumes: [trust] } } }),
      );
      const env = { HIRZ_IMAGES: `${registry}/hirz` };
      const releases = () => ({
        HIRZ_LATEST: `http://${here}:${page.port}/latest`,
        HIRZ_RELEASES: `http://${here}:${page.port}/${latest}`,
      });
      const installer = `http://${here}:${page.port}/latest/install.sh`;
      return {
        ip,
        url: `https://${ip}`,
        sh,
        /** What the documentation says, with the page of the releases of this test. */
        install: (options = "", more: Record<string, string> = {}) =>
          sh(`curl -fsSL ${installer} | sh -s -- --set HIRZ_CERTIFICATE_AUTHORITY=${authority.directory} ${options}`, {
            ...env,
            ...releases(),
            ...more,
          }),
        /** What a cloud runs when it starts the machine, with the stand-ins of the test in place of the cloud. */
        boot: (script: string, clouds: Record<string, string>) => {
          const settings = Object.entries({ HIRZ_CERTIFICATE_AUTHORITY: authority.directory, ...clouds });
          const more = settings.map(([name, value]) => `--set ${name}=${value}`).join(" ");
          const mine = script
            .replace(/https:\/\/github\.com\/\S+\/install\.sh/, installer)
            .replace("--restore", `--restore ${more}`);
          if (mine === script) throw new Error("This script does not install.");
          return sh("cat > /root/boot.sh && sh /root/boot.sh", { ...env, ...releases() }, mine);
        },
        update: () => sh("hirz-server update", { ...env, ...releases() }),
        /** The terminal of somebody on this machine who follows a guide, and what they type when they are asked. */
        guide: (part: string, replace: Record<string, string> = {}, typed: string[] = []) => {
          const given = Object.entries({ ...env, ...releases() }).map(([name, value]) => `-e ${name}=${value}`);
          const run = `exec docker exec -i ${given.join(" ")} ${id}`;
          const sudo = `
if [ "$1" = sh ]; then
  shift; [ "$1" != -s ] || shift 2
  ${run} sh -s -- --set HIRZ_CERTIFICATE_AUTHORITY=${authority.directory} "$@"
fi
[ "$2" != set ] || exec < ${JSON.stringify(join(folder, "typed"))}
${run} "$@"`;
          writeFileSync(join(folder, "typed"), typed.map((line) => `${line}\n`).join(""));
          const github = "https://github.com/salemaljebaly/hirz/releases/latest/download/install.sh";
          const mine: Record<string, string> = ["", "The address", "Move to another server"].includes(part)
            ? { [github]: installer }
            : {};
          return runGuide("docs/deploy/server.md", { part, replace: { ...mine, ...replace }, programs: { sudo } });
        },
        /** Turns the machine off the way a provider does, and takes it away. */
        destroy: async () => {
          await $`docker stop -t 120 ${id}`.quiet();
          await $`docker rm -fv ${id}`.quiet();
        },
      };
    }
    return {
      folder,
      ca: authority.ca,
      range,
      here,
      storage: `http://${range}.6`,
      stop,
      server,
      publish: async (version: string, instead?: Record<string, string>) => {
        await publish(version, instead);
        latest = version;
      },
      run,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Ubuntu as a provider gives it: with systemd, without Docker. Only the ways out are those of the test. */
async function machineImage(
  distribution: string,
  { proxy, registry, hub }: { proxy: string | undefined; registry: string; hub: string },
) {
  const folder = scratch("hirz-machine");
  const tag = `hirz-test-machine:${distribution.replace(":", "-")}`;
  const ca = process.env.NODE_EXTRA_CA_CERTS;
  await $`cp ${ca ?? "/dev/null"} ${join(folder, "ca.crt")}`.quiet();
  // The first registry is for the images we just pushed. The other one stands in for Docker Hub.
  const daemon = {
    "insecure-registries": [registry, hub],
    "registry-mirrors": [`http://${hub}`],
  };
  writeFileSync(join(folder, "daemon.json"), JSON.stringify(daemon));
  writeFileSync(join(folder, "proxy.conf"), proxy ? `Acquire::https::Proxy "${proxy}";\n` : "");
  // New versions of systemd need the second kind of control groups. A machine with the first kind has the
  // second one as well, only not mounted: this gives each server a branch of its own in it.
  writeFileSync(
    join(folder, "boot"),
    `#!/bin/sh
[ -f /sys/fs/cgroup/cgroup.controllers ] && exec /sbin/init
umount -R /sys/fs/cgroup
mount -t cgroup2 none /sys/fs/cgroup
mkdir "/sys/fs/cgroup/server-$(hostname)"
echo $$ > "/sys/fs/cgroup/server-$(hostname)/cgroup.procs"
umount /sys/fs/cgroup
exec unshare -C sh -c 'mount -t cgroup2 none /sys/fs/cgroup; exec /sbin/init'
`,
    { mode: 0o755 },
  );
  const build = process.env.HTTPS_PROXY ?? "";
  writeFileSync(
    join(folder, "Dockerfile"),
    `FROM ${distribution}
COPY ca.crt /usr/local/share/ca-certificates/proxy.crt
RUN sed -i 's|http://[a-z.]*ubuntu.com|https://archive.ubuntu.com|' /etc/apt/sources.list.d/*.sources \\
 && echo 'Acquire::https::CaInfo "/usr/local/share/ca-certificates/proxy.crt";' > /etc/apt/apt.conf.d/90ca \\
 && export https_proxy=${build} && apt-get update -qq \\
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus curl ca-certificates iproute2 sudo >/dev/null \\
 && update-ca-certificates && rm -f /etc/apt/apt.conf.d/90ca
COPY proxy.conf /etc/apt/apt.conf.d/90proxy
COPY daemon.json /etc/docker/daemon.json
COPY boot /boot.sh
CMD ["/boot.sh"]
`,
  );
  await $`docker build --network host -q -t ${tag} ${folder}`.quiet();
  return tag;
}

/** Where the domains of a test point. It knows no others. */
async function nameServer(here: string) {
  const known = new Map<string, string>();
  const reply = (asked: Buffer) => {
    const labels: string[] = [];
    let at = 12;
    for (; asked[at]; at += asked[at]! + 1) labels.push(asked.toString("latin1", at + 1, at + 1 + asked[at]!));
    const question = asked.subarray(12, at + 5);
    const address = known.get(labels.join(".").toLowerCase());
    const found = address && asked.readUInt16BE(at + 1) === 1;
    const head = Buffer.from([asked[0]!, asked[1]!, 0x81, address ? 0x80 : 0x83, 0, 1, 0, found ? 1 : 0, 0, 0, 0, 0]);
    const answer = found ? [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 1, 0, 4, ...address.split(".").map(Number)] : [];
    return Buffer.concat([head, question, Buffer.from(answer)]);
  };
  // Pebble asks over TCP, where the length stands before each message.
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (asked) => {
      const said = reply((asked as Buffer).subarray(2));
      socket.write(Buffer.concat([Buffer.from([said.length >> 8, said.length & 255]), said]));
    });
  });
  await new Promise<void>((done) => server.listen(0, here, done));
  return { known, address: `${here}:${(server.address() as AddressInfo).port}`, stop: () => server.close() };
}

const pebbleVersion = "2.10.3";
const pebbleHash = "7e33cf3e426b67e9e647c44e8cc91683caa8ab331f7a99e5e27fcee291c4c7e2";
/** The test server of Let's Encrypt. It asks a machine back on port 80 before it signs. */
async function pebble(folder: string, here: string, names: string) {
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
    externalAccountBindingRequired: false,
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
