import { setting } from "@hirz/config";
import { connect, serverPeople } from "@hirz/db";
import { and, eq, ne, sql } from "drizzle-orm";

/**
 * Who runs this server, from its own command line: for when nobody who may
 * change it can sign in. Whoever can run this can reach the database anyway.
 */
const [what, email] = process.argv.slice(2);
const usage = "Use: administrators list | add <email> | remove <email>";

async function run(): Promise<string> {
  const url = setting("DATABASE_URL");
  if (!url) throw new Error("DATABASE_URL is missing.");
  const system = connect(url, "system", 1);
  try {
    if (what === "list") {
      const { rows } = await system.execute<{ email: string }>(sql`
        select u.email from server_people sp join auth."user" u on u.id::text = sp.user_id where sp.administrator order by 1`);
      return rows.map((row) => row.email).join("\n") || "Nobody runs this server.";
    }
    if (!email || (what !== "add" && what !== "remove")) throw new Error(usage);
    const { rows } = await system.execute<{ id: string }>(
      sql`select id::text from auth."user" where lower(email) = ${email.toLowerCase()}`,
    );
    const userId = rows[0]?.id;
    if (!userId) throw new Error("Nobody signed up with this address.");
    const administrator = what === "add";
    if (!administrator) {
      const others = and(eq(serverPeople.administrator, true), ne(serverPeople.userId, userId));
      if (!(await system.$count(serverPeople, others)))
        throw new Error("Somebody has to run the server. Add another person first.");
    }
    await system
      .insert(serverPeople)
      .values({ userId, administrator })
      .onConflictDoUpdate({
        target: serverPeople.userId,
        set: { administrator, ...(administrator && { blockedAt: null }) },
      });
    return administrator ? `${email} runs this server now.` : `${email} does not run this server any more.`;
  } finally {
    await system.$client.end();
  }
}

try {
  console.log(await run());
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
