import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contract } from "@hirz/contracts";
import { command } from "../command";
import { exits, Stop, usage } from "../output";
import { linkName } from "../store";

export const projects = command({
  name: "projects",
  about: "List projects",
  async run({ out, call }) {
    const { items } = await call(contract.projects.list);
    out.print(items, () =>
      out.table(
        items.map((p) => [p.slug, p.name, p.environments.map((e) => e.slug).join(", ")]),
        ["PROJECT", "NAME", "ENVIRONMENTS"],
      ),
    );
  },
});
export const link = command({
  name: "link",
  about: "Say which project this folder belongs to",
  takes: "<project>",
  examples: ["hirz link web-shop --environment dev"],
  async run({ out, call, server, options, link: before }, [slug = options.project]) {
    if (!slug) {
      const { items } = await call(contract.projects.list);
      throw new Stop(
        "Name a project.",
        "usage",
        exits.usage,
        items.length ? `You can see: ${items.map((p) => p.slug).join(", ")}` : "You see no projects yet.",
      );
    }
    const project = await call(contract.projects.get, { project: slug });
    const environment = options.environment
      ? project.environments.find((e) => e.slug === options.environment || e.id === options.environment)
      : project.environments[0];
    if (!environment) throw usage(`The environments are: ${project.environments.map((e) => e.slug).join(", ")}`);
    const it = {
      server,
      project: project.slug,
      environment: environment.slug,
      ...(options.path && { path: options.path }),
      // What goes into the app belongs to the app and not to the environment.
      ...(before?.folder === process.cwd() && before.define && { define: before.define }),
    };
    writeFileSync(join(process.cwd(), linkName), `${JSON.stringify(it, null, 2)}\n`);
    out.print(it, `This folder uses ${project.slug}, ${environment.slug}. ${linkName} holds no secret, so commit it.`);
  },
});
export const history = command({
  name: "history",
  about: "Show who changed what",
  options: { limit: { type: "string", about: "How many, 20 when not given" } },
  async run({ out, call, project, place }, _, { limit = "20" }) {
    const { items } = await call(contract.secrets.commits, {
      project,
      query: { environment: place.environment, limit },
    });
    out.print(items, () =>
      out.table(
        items.map((c) => [
          String(c.number),
          c.createdAt.slice(0, 16).replace("T", " "),
          c.actor.name,
          String(c.changes),
          c.message,
        ]),
        ["#", "WHEN", "WHO", "CHANGES", "MESSAGE"],
      ),
    );
  },
});
export const rollback = command({
  name: "rollback",
  about: "Bring the environment back to how it was after a commit",
  takes: "<number>",
  options: { yes: { type: "boolean", short: "y", about: "Do it. Without this you only see what would change" } },
  async run({ out, call, project, place }, [number], { yes }) {
    if (!number) throw usage("Give the number of a commit, as `hirz history` shows it.");
    let after: string | undefined;
    for (;;) {
      const page = await call(contract.secrets.commits, {
        project,
        query: { environment: place.environment, limit: 200, after },
      });
      const commit = page.items.find((c) => String(c.number) === number || c.id === number);
      if (commit) {
        const answer = await call(contract.secrets.rollback, {
          project,
          commit: commit.id,
          body: { apply: !!yes, ...(place.path !== "/" && { path: place.path }) },
        });
        return out.print(answer, () =>
          [
            ...answer.changes.map(
              (c) =>
                `${{ create: "+", update: "~", delete: "-" }[c.kind]} ${c.path === "/" ? "" : `${c.path}/`}${c.name}`,
            ),
            answer.applied
              ? "Done."
              : answer.request
                ? `Sent for approval: request ${answer.request}.`
                : "Nothing changed yet. Add --yes to do it.",
          ].join("\n"),
        );
      }
      if (!page.next)
        throw new Stop(`There is no commit ${number} in ${place.environment}.`, "not_found", exits.notFound);
      after = page.next;
    }
  },
});
