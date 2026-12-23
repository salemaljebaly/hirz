#!/usr/bin/env bun
import { environment } from "@hirz/config";
import { type Command, Context, everywhere, type Options, parse } from "./command";
import { login, logout, whoami } from "./commands/account";
import { agent } from "./commands/agent";
import { insideSession, proxy, sessions, start, stop, withBundle } from "./commands/agents";
import { call } from "./commands/call";
import { cert } from "./commands/certificates";
import { connect } from "./commands/connect";
import { cosign, isCosign } from "./commands/cosign";
import { gateway, relay } from "./commands/gateway";
import { key } from "./commands/keys";
import { lease } from "./commands/lease";
import { migrate } from "./commands/migrate";
import { mobileCommand } from "./commands/mobile";
import { history, link, projects, rollback } from "./commands/places";
import { run } from "./commands/run";
import { scan } from "./commands/scan";
import { exported, get, imported, list, remove, set, types } from "./commands/secrets";
import { sign } from "./commands/sign";
import { end, exitOf, exits, Output, usage } from "./output";
import { gpg, isGpg } from "./signing/gpg";
import { version } from "./version";

export const commands: Command[] = [
  login,
  logout,
  whoami,
  projects,
  link,
  list,
  get,
  set,
  remove,
  run,
  lease,
  connect,
  key,
  cert,
  sign,
  scan,
  mobileCommand,
  agent,
  withBundle,
  start,
  insideSession,
  sessions,
  stop,
  imported,
  migrate,
  exported,
  history,
  rollback,
  types,
  gateway,
  relay,
  proxy,
  call,
];
const other: Record<string, string> = { ls: "list", rm: "delete", unset: "delete" };

const optionLines = (options: Options) =>
  Object.entries(options).map(
    ([name, o]) =>
      `  ${`${o.short ? `-${o.short}, ` : "    "}--${name}${o.type === "string" ? " <…>" : ""}`.padEnd(30)}${o.about}`,
  );
function helpFor(out: Output, it?: Command) {
  if (!it) {
    return out.print(
      { version, commands: commands.map(({ name, takes, about }) => ({ name, takes, about })) },
      [
        `${out.bold("hirz")} ${version}   Secrets for people, machines and agents.`,
        "",
        ...commands.map((c) => `  ${c.name.padEnd(10)} ${c.about}`),
        "",
        ...optionLines(everywhere),
        "",
        "  hirz <command> --help shows more about one of them.",
      ].join("\n"),
    );
  }
  out.print(
    {
      name: it.name,
      takes: it.takes,
      about: it.about,
      options: { ...it.options, ...everywhere },
      examples: it.examples,
    },
    [
      `${out.bold(`hirz ${it.name}`)}${it.takes ? ` ${it.takes}` : ""}`,
      `  ${it.about}`,
      "",
      ...(it.options ? [...optionLines(it.options), ""] : []),
      ...optionLines(everywhere),
      ...(it.examples ? ["", ...it.examples.map((e) => `  $ ${e}`)] : []),
    ].join("\n"),
  );
}

export async function main(argv: string[]): Promise<number> {
  const env = environment();
  const before = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  const json = before.includes("--json") || env.HIRZ_JSON === "1";
  const out = new Output(json, !!process.stdout.isTTY && !env.NO_COLOR && !json);
  try {
    const [name, ...rest] = argv;
    if (name === "--version" || name === "version") {
      out.print({ version }, version);
      return exits.ok;
    }
    if (!name || name === "help" || name.startsWith("-")) {
      const about = other[rest[0] ?? ""] ?? rest[0];
      helpFor(
        out,
        commands.find((c) => c.name === about),
      );
      return exits.ok;
    }
    const it = commands.find((c) => c.name === (other[name] ?? name));
    if (!it) throw usage(`There is no command ${name}. \`hirz help\` lists them.`);
    const { values, args, rest: after } = parse(it, rest);
    if (values.help) {
      helpFor(out, it);
      return exits.ok;
    }
    const context = new Context(out, values);
    return (await it.run(context, [...args, ...after], values)) ?? exits.ok;
  } catch (error) {
    out.problem(error);
    return exitOf(error);
  }
}
if (import.meta.main) {
  const given = process.argv.slice(2);
  const name = process.argv0;
  await end(await (isCosign(name) ? cosign(given) : isGpg(name) ? gpg(given) : main(given)));
}
