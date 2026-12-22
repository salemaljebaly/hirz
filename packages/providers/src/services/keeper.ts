import type { ConnectionSettings } from "@hirz/contracts";
import { type Fetch, ProviderError, part, rest, slashless } from "../http";
import { oneByOne, syncing, valuesOf } from "../sync";

const quoted = (text: string) => `'${text.replaceAll("'", `'"'"'`)}'`;
export function keeperConnection({ url, apiKey }: ConnectionSettings<"keeper-password-manager">, send: Fetch) {
  const api = rest("Keeper", `${slashless(url)}/api/v2`, { "api-key": apiKey }, send);
  /** Commander takes a command, works on it, and has the answer some moments later. */
  const run = async <T = any>(command: string): Promise<T> => {
    const { request_id } = await api("POST", "/executecommand-async", { command });
    for (let i = 0; i < 120; i++) {
      const { status } = await api("GET", `/status/${part(request_id)}`);
      if (status === "completed" || status === "failed") {
        const answer = await api("GET", `/result/${part(request_id)}`);
        if (answer.status !== "success")
          throw new ProviderError("Keeper", 400, "refused", "Keeper Commander refused the command.");
        return answer.data;
      }
      if (status === "expired") break;
      await new Promise((go) => setTimeout(go, Math.min(1000, 100 * (i + 1))));
    }
    throw new ProviderError("Keeper", 0, "no_answer", "Keeper Commander did not finish in time.");
  };
  return { run, check: async () => (await run<{ user: string }>("whoami --format json")).user };
}
type Keeper = ReturnType<typeof keeperConnection>;
type Entry = { type?: string; uid: string; name?: string; title?: string };
type Record_ = { password?: string; fields?: { type: string; value: unknown[] }[] };

export const keeperSync = syncing<Keeper, "keeper-password-manager">("keeper-password-manager", {
  place({ run }, { folder }) {
    // Encoded, because Commander gives a meaning to values that start with a dollar sign.
    const field = (value: string) => `password=$BASE64:${Buffer.from(value).toString("base64")}`;
    return {
      async read(wanted) {
        const all = (await run<Entry[] | null>(`ls -l -r --format json ${quoted(folder)}`)) ?? [];
        const there = all
          .filter(({ type }) => type !== "folder")
          .map(({ uid, name, title }) => ({ key: (title ?? name)!, ref: uid }));
        return valuesOf(
          there,
          wanted,
          async ({ ref }) => {
            const found = await run<Record_>(`get --format json --unmask ${ref}`);
            return found.password ?? String(found.fields?.find(({ type }) => type === "password")?.value[0] ?? "");
          },
          1,
        );
      },
      apply: oneByOne(
        {
          write: (key, value, was) =>
            run(
              was
                ? `record-update --force --record ${was.ref} ${field(value)}`
                : `record-add --force --record-type login --folder ${quoted(folder)} --title ${quoted(key)} ${field(value)}`,
            ),
          remove: ({ ref }) => run(`rm --force ${ref}`),
        },
        1,
      ),
    };
  },
});
