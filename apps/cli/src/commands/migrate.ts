import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { type Answer, contract, leftovers, type MigrationKind, migrationKinds } from "@hirz/contracts";
import { formatOf } from "@hirz/formats";
import { command } from "../command";
import { exits, type Output, Stop, usage } from "../output";

type Report = Answer<typeof contract.migrations.compare>;
const kinds = Object.keys(migrationKinds) as MigrationKind[];
/** Folders that hold what tools have made or fetched. */
const skipped = /^(node_modules|vendor|dist|build|target|\.git|\.next|\.venv)$/;

/** Every file with secrets under a folder. Links are not followed, so nothing outside is read by accident. */
function filesIn(root: string) {
  if (!statSync(root).isDirectory()) return [{ path: basename(root), content: readFileSync(root, "utf8") }];
  const found: { path: string; content: string }[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory() && !skipped.test(entry.name)) walk(path);
      else if (entry.isFile() && formatOf(entry.name) === "env")
        found.push({ path: relative(root, path).replaceAll("\\", "/"), content: readFileSync(path, "utf8") });
    }
  };
  walk(root);
  return found;
}
const pairs = (all: string[] = [], option: string) =>
  Object.fromEntries(
    all.map((text) => {
      const at = text.indexOf("=");
      if (at < 1) throw usage(`--${option} takes name=value.`);
      return [text.slice(0, at), text.slice(at + 1)];
    }),
  );
/** What is typed is text. `true` and `false` are meant as such. */
const typed = (all: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(all).map(([key, text]) => [key, text === "true" ? true : text === "false" ? false : text]),
  );

function show(out: Output, report: Report) {
  const { project, environments } = report;
  const sums = environments.map((one) => {
    const { check } = one;
    const state = check ? (check.matches ? `checked, ${check.here.checksum.slice(0, 8)}` : "differs") : "";
    return [
      one.slug,
      ...[one.there, one.create, one.update, one.keep, one.same].map(String),
      one.needsApproval ? "needs approval" : state,
    ];
  });
  const groups = Map.groupBy(report.leftovers, ({ kind }) => kind);
  return [
    out.bold(`${project.isNew ? "New project" : "Project"} ${project.name} (${project.slug})`),
    out.table(sums, ["ENVIRONMENT", "THERE", "NEW", "CHANGED", "KEPT", "SAME", ""]),
    ...(report.renamed.length ? ["", out.bold("Renamed")] : []),
    ...report.renamed.map(({ from, to, where }) => `  ${where ? `${where} ` : ""}${from} → ${to}`),
    ...(groups.size ? ["", out.bold("Look at these yourself")] : []),
    ...[...groups].flatMap(([kind, list]) => [
      `  ${leftovers[kind]}`,
      ...list
        .slice(0, 10)
        .map(({ name, where, count }) =>
          out.dim(`    ${[name, where, count && `(${count})`].filter(Boolean).join("  ")}`),
        ),
      ...(list.length > 10 ? [out.dim(`    and ${list.length - 10} more`)] : []),
    ]),
  ].join("\n");
}

export const migrate = command({
  name: "migrate",
  about: "Move everything over from .env files or another tool. Shows what would happen first",
  takes: "[<folder | file>]",
  options: {
    from: { type: "string", about: `One of ${kinds.join(", ")}` },
    connection: { type: "string", about: "The name or id of the connection to read with" },
    set: { type: "string", multiple: true, about: "What to read: project=…, mount=…, path=…" },
    name: { type: "string", about: "The name of the new project. For one that exists use --project" },
    only: {
      type: "string",
      multiple: true,
      about: "Only this environment, and what it is called here: production=prod",
    },
    replace: { type: "boolean", about: "Also change secrets that are here with another value" },
    yes: { type: "boolean", short: "y", about: "Do it. Without this you only see what would happen" },
  },
  examples: [
    "hirz migrate . --name Shop",
    "hirz migrate . --project shop --yes",
    "hirz migrate --from hashicorp-vault --connection vault --set mount=secret --set layout=first-folder",
  ],
  async run({ out, call, options }, [folder], { from = "files", connection, set, name, only, replace, yes }) {
    if (!kinds.includes(from as MigrationKind)) throw usage(`--from takes one of these: ${kinds.join(", ")}`);
    const kind = from as MigrationKind;
    const source: Record<string, unknown> = typed(pairs(set, "set"));
    let id: string | undefined;
    if (kind === "files") {
      if (!folder) throw usage("Name a folder or a file.");
      const files = filesIn(folder);
      if (!files.length) throw new Stop(`There are no .env files in ${folder}.`, "empty_folder", exits.notFound);
      const own = basename(resolve(folder));
      Object.assign(source, { name: own.startsWith(".") ? "Files" : own, ...source, files });
    } else {
      if (!connection) throw usage("Name a connection with --connection.");
      const { items } = await call(contract.connections.list, {});
      const needed = migrationKinds[kind].connection;
      const found = items.find((one) => one.id === connection || one.name === connection);
      if (!found)
        throw new Stop(
          `There is no connection called ${connection}.`,
          "not_found",
          exits.notFound,
          `It has to lead to ${needed}.`,
        );
      id = found.id;
    }
    const body = {
      kind,
      source,
      ...(id && { connection: id }),
      to: { ...(options.project ? { project: options.project } : {}), ...(name && { name }) },
      ...(only && { environments: pairs(only, "only") }),
      replace,
    };
    const report = await call(contract.migrations.compare, { body });
    if (!yes) {
      return out.print(report, () => `${show(out, report)}\n\nNothing was written. Add --yes to do it.`);
    }
    const written = await call(contract.migrations.write, { body: { ...body, id: report.id } });
    out.print(written, () =>
      [show(out, written), ...(written.requests.length ? ["", "Some changes wait for an approval."] : [])].join("\n"),
    );
  },
});
