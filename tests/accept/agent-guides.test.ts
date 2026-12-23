import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { $ } from "bun";
import { type AgentBench, agentBench } from "../support/agents";
import { type Composed, composed } from "../support/composed";
import { container } from "../support/container";
import { downloads } from "../support/downloads";
import { agentProgram, runGuide } from "../support/guide";
import { scratch } from "../support/scratch";
import type { Client } from "../support/server";

const root = join(import.meta.dir, "../..");
const laptop = async (boss: Client) =>
  (await boss.call(contract.tokens.create, { body: { name: "Laptop", days: 1 } })).token;
type Steps = Awaited<ReturnType<typeof runGuide>>;
/** The agent used the service, was answered, and saw no credential anywhere. */
function proves(steps: Steps, key: string, times: number) {
  const ran = steps.filter(({ said }) => /^my-agent /m.test(said));
  expect(ran.length).toBe(times);
  for (const { said } of ran) {
    expect(said).toContain("/v1/orders");
    expect(said).toContain("*".repeat(key.length));
  }
  for (const { step, said } of steps) expect({ step, leaks: said.includes(key) }).toEqual({ step, leaks: false });
}

describe("on your own computer", () => {
  let bench: AgentBench;
  beforeAll(async () => {
    bench = await agentBench();
  });
  afterAll(() => bench?.stop());

  test("docs/agents.md", async () => {
    const { server, api, boss, key, folder } = bench;
    const trust = join(folder, "shop.pem");
    writeFileSync(trust, api.trust);
    const steps = await runGuide("docs/agents.md", {
      replace: { "api.example.com": api.here },
      env: {
        ...{ HIRZ_URL: server.url, HIRZ_TOKEN: await laptop(boss), NODE_EXTRA_CA_CERTS: trust },
        HIRZ_PROXY_ALLOW: api.here,
      },
      programs: { "my-agent": agentProgram(`https://${api.here}`) },
    });
    proves(steps, key, 4);
    const said = (part: string) => steps.find(({ step }) => step.includes(part))!.said;
    expect(said("--mcp-config")).toMatch(/^my-agent --mcp-config \/\S+\/mcp\.json$/m);
    expect(said("SHOP_API_KEY")).toContain('"url":"/v1/orders"');
    expect(said("sessions --all")).toContain("shop/helper");
    expect(said("sessions --all")).toMatch(/Stopped \d+\./);
  }, 60_000);

  test("docs/agents/proxy.md, as a program", async () => {
    const { server, api, boss, key, folder } = bench;
    const trust = join(folder, "shop.pem");
    writeFileSync(trust, api.trust);
    const proof = await boss.call(contract.proxies.create, { body: { name: "Beside the agents" } });
    const port = String(20_000 + Math.floor(Math.random() * 20_000));
    const steps = await runGuide("docs/agents/proxy.md", {
      part: "As a program",
      replace: {
        "--port 4180 --folder /var/lib/hirz-proxy --allow internet": `--port ${port} --folder ${scratch("hirz-proxy")} --allow ${api.here}`,
        "proxy.internal:4180": `localhost:${port}`,
      },
      env: {
        ...{ HIRZ_URL: server.url, HIRZ_TOKEN: await laptop(boss), HIRZ_PROXY_TOKEN: proof.token },
        ...{ HIRZ_PROJECT: "shop", NODE_EXTRA_CA_CERTS: trust },
      },
      forever: ["proxy"],
      // The API stands on this machine, where an agent would go without the proxy.
      programs: { "my-agent": `export NO_PROXY= no_proxy=\n${agentProgram(`https://${api.here}`)}` },
    });
    proves(steps, key, 1);
  }, 60_000);
});

describe("in containers", () => {
  let stack: Composed;
  let own: Awaited<ReturnType<typeof runtime>>;
  /** An image of the reader with the program in it, and a place that has the command line to download. */
  async function runtime() {
    const folder = scratch("hirz-image");
    const image = `my-image-${stack.port}`;
    writeFileSync(join(folder, "my-agent"), `#!/bin/sh\n${agentProgram("https://shop.test:8443")}\n`);
    chmodSync(join(folder, "my-agent"), 0o755);
    writeFileSync(join(folder, "Dockerfile"), "FROM node:26\nCOPY my-agent /usr/local/bin/\n");
    const [program] = await Promise.all([downloads(), $`docker build -q -t ${image} ${folder}`.quiet()]);
    const outside = (await $`docker network inspect bridge -f ${"{{(index .IPAM.Config 0).Gateway}}"}`.text()).trim();
    return { image, folder, program, outside };
  }
  beforeAll(async () => {
    stack = await composed();
    own = await runtime();
  }, 600_000);
  afterAll(async () => {
    own?.program.stop();
    await stack?.stop();
    if (own) await $`docker rmi -f ${own.image} ${own.image}-hirz`.quiet().nothrow();
  }, 60_000);
  const env = async () => ({ ...stack.env, HIRZ_TOKEN: await laptop(stack.boss) });

  test("docs/agents/containers.md", async () => {
    const steps = await runGuide("docs/agents/containers.md", {
      replace: {
        "docker compose --profile agents up -d --wait": "docker compose --profile agents up -d --wait proxy",
        "my-agent-image": `${own.image}-hirz`,
        "my-image": own.image,
        hirz_agents: `${stack.name}_agents`,
        ...own.program.replace(own.outside),
      },
      env: await env(),
    });
    proves(steps, stack.key, 3);
    expect(steps.at(-1)!.said).toBe("Stopped 1.\n");
  }, 300_000);

  test("docs/agents/dev-containers.md", async () => {
    const cli = join(root, "node_modules/.bin/devcontainer");
    const steps = await runGuide("docs/agents/dev-containers.md", {
      replace: { "my-image": own.image, hirz_agents: `${stack.name}_agents` },
      env: await env(),
      programs: { devcontainer: `exec node ${cli} "$@"` },
    });
    const id = /"containerId":"(\w+)"/.exec(steps[0]!.said)?.[1];
    if (id) await $`docker rm -f ${id}`.quiet();
    proves(steps, stack.key, 1);
  }, 120_000);

  test("docs/agents/other-machines.md", async () => {
    const image = "linuxserver/openssh-server:latest";
    const { folder } = own;
    const keys = "ssh-keygen -q -t ed25519 -N '' -f /work/key && chmod 644 /work/key";
    await $`docker run --rm -v ${folder}:/work --entrypoint sh ${image} -c ${keys}`.quiet();
    const sandbox = await container(image, {
      port: 2222,
      args: ["-v", `${folder}/my-agent:/usr/local/bin/my-agent:ro`],
      env: { USER_NAME: "me", PUBLIC_KEY: readFileSync(join(folder, "key.pub"), "utf8").trim() },
      ready: async (_, id) => {
        const up = "ls /config/.ssh/authorized_keys /config/ssh_host_keys/ssh_host_ed25519_key.pub && pgrep sshd";
        return (await $`docker exec ${id} sh -c ${up}`.quiet().nothrow()).exitCode === 0;
      },
    });
    try {
      const allow =
        "sed -i 's/^#*AllowTcpForwarding.*/AllowTcpForwarding yes/' /config/sshd/sshd_config; pkill -HUP -o sshd";
      await sandbox.run("sh", "-c", allow);
      const [, port] = sandbox.address.split(":");
      const place = `Host sandbox\n  HostName 127.0.0.1\n  Port ${port}\n  User me\n  IdentityFile /root/key\n  StrictHostKeyChecking no\n  LogLevel ERROR\n`;
      writeFileSync(join(folder, "ssh-config"), place);
      const client = `cp /work/key /root/key; chmod 600 /root/key; exec ssh -F /work/ssh-config "$@"`;
      const steps = await runGuide("docs/agents/other-machines.md", {
        replace: { "4180:localhost:4180": `4180:localhost:${stack.port + 1}` },
        env: await env(),
        programs: {
          ssh: `exec docker run --rm -i --network host -v ${folder}:/work --entrypoint sh ${image} -c '${client}' ssh "$@"`,
        },
      });
      proves(steps, stack.key, 1);
    } finally {
      await sandbox.stop();
    }
  }, 120_000);

  test("docs/agents/proxy.md", async () => {
    const network = `agents-${stack.port}`;
    const proxy = `hirz-proxy-${stack.port}`;
    try {
      const steps = await runGuide("docs/agents/proxy.md", {
        without: "As a program",
        replace: {
          "gateway_mode_ipv4=isolated agents": `gateway_mode_ipv4=isolated ${network}`,
          "--network agents": `--network ${network}`,
          "docker network connect bridge": `docker network connect ${stack.name}_default`,
          "HIRZ_URL=https://hirz.example.com": "HIRZ_ALLOW_HTTP=1 -e HIRZ_URL=http://api:4000",
          "HIRZ_PROXY_ALLOW=internet": "HIRZ_PROXY_ALLOW=internet,shop.test",
          "hirz-proxy": proxy,
          "my-image": own.image,
        },
        env: await env(),
      });
      proves(steps, stack.key, 1);
      // A new start keeps the certificate that running agents trust.
      const certificate = () => $`docker exec ${proxy} sha256sum /data/identity.json`.quiet().text();
      const before = await certificate();
      await $`docker restart ${proxy}`.quiet();
      expect(await certificate()).toBe(before);
    } finally {
      await $`docker rm -f ${proxy}`.quiet().nothrow();
      await $`docker volume rm ${proxy}`.quiet().nothrow();
      await $`docker network rm ${network}`.quiet().nothrow();
    }
  }, 120_000);
});
