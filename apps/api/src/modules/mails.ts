import { environments, projects, requests, secrets } from "@hirz/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Services } from "../core/context";
import type { JobData } from "../core/jobs";

type About = { subject: string; lines: string[]; page: string };
type Write = (services: Services, id: string) => Promise<About | undefined>;

const aboutRequest =
  (subject: (row: { who: string; project: string; status: string; kind: string }) => string): Write =>
  async ({ system }, id) => {
    const [row] = await system
      .select({ request: requests, project: projects.name, slug: projects.slug })
      .from(requests)
      .innerJoin(projects, eq(projects.id, requests.projectId))
      .where(eq(requests.id, id));
    if (!row) return;
    const { requesterName: who, status, kind, reason, summary } = row.request;
    const { environment, path } = summary as { environment: string; path?: string };
    return {
      subject: subject({ who, project: row.project, status, kind }),
      lines: [`${row.project}, ${environment}${path && path !== "/" ? path : ""}`, reason],
      page: `/requests/${row.slug}/${id}`,
    };
  };
const outcomes: Record<string, string> = {
  approved: "was approved",
  merged: "was approved and is saved",
  refused: "was refused",
  outdated: "was approved, but somebody changed the same secrets meanwhile, so nothing was saved",
};

/** Everything a mail says is read when it is sent, and none of it is a value. */
const mails: Record<string, Write> = {
  reminder: async ({ system }, id) => {
    const [row] = await system
      .select({
        name: secrets.name,
        reminder: secrets.reminder,
        project: projects.name,
        slug: projects.slug,
        environment: environments.name,
      })
      .from(secrets)
      .innerJoin(environments, eq(environments.id, secrets.environmentId))
      .innerJoin(projects, eq(projects.id, secrets.projectId))
      .where(and(eq(secrets.id, id), isNull(secrets.deletedAt), isNull(projects.deletedAt)));
    return (
      row && {
        subject: `Time to change ${row.name} in ${row.project}`,
        lines: [`${row.name} (${row.project}, ${row.environment}) is due to be changed.`, row.reminder?.note ?? ""],
        page: `/projects/${row.slug}`,
      }
    );
  },
  "request-open": aboutRequest(({ who, project, kind }) =>
    kind === "access" ? `${who} asks for access to ${project}` : `${who} asks to change secrets in ${project}`,
  ),
  "request-closed": aboutRequest(
    ({ project, status }) => `Your request in ${project} ${outcomes[status] ?? "was closed"}`,
  ),
  "request-glass": aboutRequest(({ who, project }) => `Emergency: ${who} went on without an approval in ${project}`),
};

export async function sendMail(services: Services, { kind, id, to }: JobData["mail.send"]) {
  const about = await mails[kind]?.(services, id);
  const person = await services.system.execute<{ email: string }>(
    sql`select email from auth."user" where id::text = ${to}`,
  );
  const email = person.rows[0]?.email;
  if (!about || !email) return;
  await services.mail({
    to: email,
    subject: about.subject,
    text: [...about.lines, `${services.settings.HIRZ_URL}${about.page}`].filter(Boolean).join("\n\n"),
  });
}
