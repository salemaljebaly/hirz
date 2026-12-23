import { mkdirSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import {
  bundleOf,
  door,
  fromServer,
  identityIn,
  mcpConfig,
  newIdentity,
  type SetUp,
  sshConfig,
  startProxy,
  surroundings,
} from "@hirz/broker";
import { type Answer, contract } from "@hirz/contracts";
import { type Context, command } from "../command";
import { exits, Stop, usage } from "../output";
import { endOf, Programs } from "../program";
import { portOf, rulesOf, untilStopped } from "../service";
import { folderForNow } from "../store";
import { version } from "../version";
import { secondsOf } from "./lease";

type Env = Record<string, string | undefined>;
/** Certificates of a company, for proxies that stand behind another one. */
const trustOf = async (env: Env) => (env.NODE_EXTRA_CA_CERTS ? [await Bun.file(env.NODE_EXTRA_CA_CERTS).text()] : []);

const looksSecret = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|(API|ACCESS|PRIVATE)_?KEY)$/i;

/** Starts the program of an agent with everything it needs to reach what its bundle has, and nothing that opens it. */
async function inside(
  context: Context,
  args: string[],
  to: {
    proxy: string;
    token: string;
    setUp: SetUp;
    certificate: string;
    skills?: string | undefined;
  },
): Promise<number> {
  const { proxy, token, setUp, certificate } = to;
  const { folder, remove } = folderForNow("hirz-agent");
  const url = new URL(proxy);
  const sockets = setUp.services.filter(({ kind }) => kind !== "http" && kind !== "mcp");
  const doors = await Promise.all(
    sockets.map(async ({ name }) => ({
      service: name,
      host: "127.0.0.1",
      ...(await door({ host: url.hostname, port: Number(url.port || 80), token }, name)),
    })),
  );
  try {
    writeFileSync(join(folder, "ca.pem"), certificate);
    writeFileSync(join(folder, "bundle.pem"), bundleOf(certificate));
    writeFileSync(join(folder, "mcp.json"), mcpConfig(setUp, { proxy, token }));
    const shells = doors.filter(({ service }) => sockets.some(({ name, kind }) => name === service && kind === "ssh"));
    writeFileSync(join(folder, "ssh"), sshConfig(shells));
    const skills = to.skills ? resolve(to.skills) : join(folder, "skills");
    for (const { name, description, text } of setUp.skills) {
      mkdirSync(join(skills, name), { recursive: true });
      const head = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n`;
      writeFileSync(join(skills, name, "SKILL.md"), head + text);
    }
    const values = {
      ...surroundings(setUp, {
        ...{ proxy, token, doors },
        certificate: `${folder}/ca.pem`,
        bundle: `${folder}/bundle.pem`,
        mcp: `${folder}/mcp.json`,
      }),
      ...(shells.length && { HIRZ_SSH_CONFIG: `${folder}/ssh`, GIT_SSH_COMMAND: `ssh -F ${folder}/ssh` }),
      ...(setUp.skills.length && { HIRZ_SKILLS: skills }),
    };
    const own = Object.keys(context.env).filter((name) => looksSecret.test(name) && !(name in values));
    const kept = own.filter((name) => !["HIRZ_TOKEN", "HIRZ_ID_TOKEN", "HIRZ_CLIENT_SECRET"].includes(name));
    if (kept.length) context.out.note(`The agent can read these of your own environment: ${kept.join(", ")}.`);
    const programs = new Programs(context, args, { "no-mask": true, "allow-loader-names": true });
    return await endOf(programs.start(values));
  } finally {
    for (const { close } of doors) close();
    remove();
  }
}
const names = (list: string[] | undefined) =>
  list
    ?.flatMap((text) => text.split(","))
    .map((text) => text.trim())
    .filter(Boolean);
const startOptions = {
  name: { type: "string", about: "What it is called in the dashboard. The name of the program by default" },
  task: { type: "string", about: "What it is for. Whoever approves something sees it" },
  for: { type: "string", about: "How long at most: 30m, 8h. It ends together with the program anyway" },
  only: { type: "string", multiple: true, about: "Fewer services than the bundle has: shop-api,orders" },
  skills: { type: "string", about: "Write the shared skills into this folder, such as .agents/skills" },
} as const;
const startOf = (options: { name?: string; task?: string; for?: string; only?: string[] }, program: string) => ({
  name: (options.name ?? program.split("/").at(-1) ?? "Agent").slice(0, 100),
  ...(options.task && { task: options.task }),
  ...(options.for && { seconds: secondsOf(options.for) }),
  ...(options.only && { services: names(options.only)! }),
});

/** The one bundle that is meant. A name may be there in more than one project. */
async function bundleNamed({ call, env, link, options }: Context, name: string) {
  const { items } = await call(contract.bundles.mine, {});
  const wanted = options.project ?? env.HIRZ_PROJECT;
  const all = items.filter((one) => one.name === name && (!wanted || one.project.slug === wanted));
  const fitting = all.length > 1 ? all.filter(({ project }) => project.slug === link?.project) : all;
  if (fitting.length === 1) return { project: fitting[0]!.project.slug, bundle: name };
  if (all.length)
    throw usage(
      `${name} is in more than one project: ${all.map(({ project }) => project.slug).join(", ")}. Use --project.`,
    );
  const hint = "`hirz sessions --bundles` lists yours.";
  throw new Stop(`There is no bundle ${name} for you.`, "not_found", exits.notFound, hint);
}

export const withBundle = command({
  name: "with",
  about: "Start an agent that can use the credentials of a bundle and never sees them",
  takes: "<bundle> -- <program> [arguments]",
  options: {
    ...startOptions,
    proxy: { type: "string", about: "Use a proxy that runs somewhere else: http://proxy.internal:4180" },
    allow: { type: "string", multiple: true, about: "Where the proxy may go, besides the internet: localhost:5432" },
  },
  examples: [
    "hirz with helper -- my-agent",
    'hirz with helper --task "Answer ticket 7" --for 1h -- my-agent --print "Go"',
    "hirz with helper --allow localhost:5432 -- my-agent",
  ],
  async run(context, [bundle, ...args], options) {
    const { out, env, server, call } = context;
    if (!bundle) throw usage("Name a bundle. `hirz sessions --bundles` lists yours.");
    if (!args.length) throw usage("Name a program after `--`, like `hirz with helper -- my-agent`.");
    const session = await call(contract.agentSessions.start, {
      body: { ...(await bundleNamed(context, bundle)), ...startOf(options, args[0]!) },
    });
    const { token } = session;
    const source = fromServer({ url: server, proof: session.key, version, agent: "hirz-cli" });
    let running: ReturnType<typeof startProxy> | undefined;
    try {
      let proxy = options.proxy?.replace(/\/$/, "");
      let certificate: string;
      if (proxy) certificate = await certificateOf(proxy);
      else {
        const identity = await newIdentity();
        certificate = identity.authority.certificate;
        const rules = rulesOf([env.HIRZ_PROXY_ALLOW ?? "", ...(options.allow ?? [])]);
        running = startProxy({
          ...{ ...identity, source, port: 0, hostname: "127.0.0.1", trust: await trustOf(env) },
          ...(rules.length && { extra: rules }),
          log: (text, problem) => problem && out.note(text),
        });
        proxy = `http://127.0.0.1:${await running.ready}`;
      }
      const setUp = await source.setUp(token);
      out.note(
        `${session.name} may use ${session.services.join(", ") || "nothing"} until ${session.expiresAt.slice(0, 16).replace("T", " ")}. Stop it with \`hirz stop ${session.id}\`.`,
      );
      return await inside(context, args, {
        ...{ proxy, token, setUp, certificate, skills: options.skills },
      });
    } finally {
      await source.leave(token).catch(() => {});
      await running?.stop();
    }
  },
});

async function certificateOf(proxy: string): Promise<string> {
  const answer = await fetch(`${proxy}/ca.pem`, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
  if (!answer?.ok) throw new Stop(`${proxy} does not answer.`, "unreachable", exits.unavailable);
  return answer.text();
}
/** The session that this program runs in. It knows nothing but its proxy. */
async function here(env: Env) {
  const { HIRZ_AGENT_PROXY: proxy, HIRZ_AGENT_TOKEN: token } = env;
  if (!proxy || !token)
    throw new Stop(
      "There is no session here.",
      "no_session",
      exits.usage,
      "Set HIRZ_AGENT_PROXY and HIRZ_AGENT_TOKEN, or start with `hirz with <bundle> -- <program>`.",
    );
  const ask = async <T>(method: "GET" | "POST", path: string, body?: unknown, as = token): Promise<T> => {
    const answer = await fetch(`${proxy}${path}`, {
      ...{ method, headers: { "x-hirz-session": as }, signal: AbortSignal.timeout(20_000) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }).catch(() => undefined);
    if (!answer) throw new Stop(`${proxy} does not answer.`, "unreachable", exits.unavailable);
    const said = await answer.text();
    if (answer.ok) return JSON.parse(said);
    const { error } = said.startsWith("{") ? JSON.parse(said) : { error: { code: "failed", message: said.trim() } };
    throw new Stop(error.message, error.code, answer.status === 401 ? exits.notSignedIn : exits.failed);
  };
  return { proxy: proxy.replace(/\/$/, ""), token, ask };
}

export const start = command({
  name: "start",
  about: "Begin a session for an agent that runs somewhere else, such as in a container",
  takes: "<bundle>",
  options: { name: startOptions.name, task: startOptions.task, for: startOptions.for, only: startOptions.only },
  examples: ["HIRZ_AGENT_TOKEN=$(hirz start helper --for 1h --reveal)", "hirz start helper --json --reveal"],
  async run(context, [bundle, ...rest], options) {
    if (!bundle || rest.length) throw usage("Name one bundle. `hirz sessions --bundles` lists yours.");
    if (!options.reveal) throw usage("Add --reveal. The token that the agent needs is shown once.");
    const { out, call } = context;
    // The key opens the credentials. Only `hirz with` has a use for it, so nobody gets to see it.
    const { key: _, ...session } = await call(contract.agentSessions.start, {
      body: { ...(await bundleNamed(context, bundle)), ...startOf(options, bundle) },
    });
    out.print(session, session.token);
  },
});

export const insideSession = command({
  name: "inside",
  about: "Start a program in a session that somebody else began, for containers and sandboxes",
  takes: "-- <program> [arguments]",
  options: {
    skills: startOptions.skills,
    child: { type: "boolean", about: "Give it a session of its own, with no more than this one has" },
    name: startOptions.name,
    task: startOptions.task,
    for: startOptions.for,
    only: startOptions.only,
  },
  examples: [
    "HIRZ_AGENT_PROXY=http://proxy:4180 HIRZ_AGENT_TOKEN=hzn_… hirz inside -- my-agent",
    "hirz inside --child --only shop-api -- helper",
  ],
  async run(context, args, options) {
    if (!args.length) throw usage("Name a program after `--`, like `hirz inside -- my-agent`.");
    const { proxy, token: own, ask } = await here(context.env);
    const child = options.child
      ? await ask<Answer<typeof contract.broker.child>>("POST", "/child", startOf(options, args[0]!))
      : undefined;
    const token = child?.token ?? own;
    try {
      const setUp = await ask<SetUp>("GET", "/setup", undefined, token);
      return await inside(context, args, {
        ...{ proxy, token, setUp, certificate: await certificateOf(proxy), skills: options.skills },
      });
    } finally {
      if (child) await ask("POST", "/leave", undefined, token).catch(() => {});
    }
  },
});

export const sessions = command({
  name: "sessions",
  about: "List agents that run, and what they asked for",
  takes: "[session]",
  options: {
    all: { type: "boolean", about: "Also those that are over" },
    bundles: { type: "boolean", about: "List the bundles that you may start an agent with" },
  },
  examples: ["hirz sessions", "hirz sessions 0199…", "hirz sessions --bundles"],
  async run({ out, call, options: { project } }, [id], options) {
    if (options.bundles) {
      const { items } = await call(contract.bundles.mine, {});
      const rows = items.map((one) => [
        ...[one.name, one.project.slug, one.services.map(({ name }) => name).join(", "), one.description],
      ]);
      return out.print(items, () => out.table(rows, ["BUNDLE", "PROJECT", "SERVICES", "ABOUT"]));
    }
    if (id) {
      const { items } = await call(contract.agentSessions.requests, { session: id, query: { limit: 200 } });
      const rows = items
        .toReversed()
        .map((one) => [
          ...[one.at.slice(11, 19), one.outcome, String(one.status ?? ""), one.method, one.tool ?? "", one.target],
        ]);
      return out.print(items, () => out.table(rows, ["TIME", "OUTCOME", "STATUS", "METHOD", "TOOL", "TARGET"]));
    }
    const states = options.all ? (["running", "over"] as const) : (["running"] as const);
    const pages = await Promise.all(
      states.map((state) => call(contract.agentSessions.list, { query: { state, project, limit: 100 } })),
    );
    const items = pages.flatMap((page) => page.items);
    const rows = items.map((one) => [
      ...[one.id, one.state, one.name, one.holder.name, `${one.project.slug}/${one.bundle.name}`, String(one.requests)],
      String(one.refused),
    ]);
    out.print(items, () => out.table(rows, ["SESSION", "STATE", "NAME", "OF", "BUNDLE", "REQUESTS", "REFUSED"]));
  },
});

export const stop = command({
  name: "stop",
  about: "Stop agents. Open connections are cut within two seconds",
  takes: "<session…>",
  options: { all: { type: "boolean", about: "Every agent that you may stop, or with --project all of that project" } },
  examples: ["hirz stop 0199…", "hirz stop --all"],
  async run({ out, call, options: { project } }, ids, options) {
    if (!ids.length === !options.all) throw usage("Name a session, or use --all.");
    if (options.all) {
      const { stopped } = await call(contract.agentSessions.stopAll, { body: { ...(project && { project }) } });
      return out.print({ stopped }, `Stopped ${stopped}.`);
    }
    for (const session of ids) await call(contract.agentSessions.stop, { session });
    out.print({ stopped: ids.length }, `Stopped ${ids.length}.`);
  },
});

const ownAddress = () =>
  Object.values(networkInterfaces())
    .flatMap((all) => all ?? [])
    .find(({ internal, family }) => !internal && family === "IPv4")?.address ?? hostname();

export const proxy = command({
  name: "proxy",
  about: "Run a proxy for agents. It puts the credentials in, so agents never have them",
  options: {
    port: { type: "string", about: "Where it listens (4180)" },
    folder: { type: "string", about: "Where it keeps its certificate, so agents trust it after a new start" },
    address: { type: "string", about: "How agents reach it, for the list in the dashboard" },
    allow: {
      type: "string",
      multiple: true,
      about: "Where it may go: internet, *.internal, 10.0.0.0/8:5432. Anywhere but this machine by default",
    },
  },
  examples: ["HIRZ_PROXY_TOKEN=hzx_… hirz proxy", "hirz proxy --folder /var/lib/hirz-proxy --allow '*.internal'"],
  async run(context, args, options) {
    const { out, env, server } = context;
    if (args.length) throw usage("`hirz proxy` takes no arguments.");
    const file = env.HIRZ_PROXY_TOKEN_FILE;
    const proof = file ? (await Bun.file(file).text()).trim() : env.HIRZ_PROXY_TOKEN;
    if (!proof)
      throw new Stop(
        "The proxy has no token.",
        "no_token",
        exits.usage,
        "Add a proxy in the dashboard and set HIRZ_PROXY_TOKEN.",
      );
    const port = portOf(options.port ?? env.PORT, 4180);
    const folder = options.folder ?? env.HIRZ_PROXY_FOLDER;
    const running = startProxy({
      ...(folder ? await identityIn(folder) : await newIdentity()),
      ...{ port, trust: await trustOf(env), rules: rulesOf([env.HIRZ_PROXY_ALLOW ?? "", ...(options.allow ?? [])]) },
      source: fromServer({
        ...{ url: server, proof, version },
        address: options.address ?? env.HIRZ_PROXY_ADDRESS ?? `http://${ownAddress()}:${port}`,
      }),
      log: (text) => out.note(`${new Date().toISOString()} ${text}`),
    });
    out.note(`The proxy listens on port ${await running.ready}.`);
    await untilStopped(running.stop);
  },
});
