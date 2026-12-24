import { parse } from "@hirz/formats";

/** One secret outside the folder of the sample. */
export const elsewhere = { "staging.shared.API_URL": "https://staging.example.com" };

type Problem = { problem: "missing" | "circle"; of: string };
export type Filled = { name: string } & ({ value: string } | Problem);

/**
 * What the server does with references, for the sample on the page about secrets: `${NAME}` is a secret beside it,
 * `${environment.folder.NAME}` one somewhere else, and `$${NAME}` stays. The server has its own code, and a test
 * compares the two.
 */
export function fillReferences(text: string, elsewhere: Record<string, string>): Filled[] {
  const here = new Map(parse(text, "env").map(({ name, value }) => [name, value]));
  let problem: Problem | undefined;
  const fill = (name: string, trail: string[]): string => {
    const value = here.get(name) ?? (Object.hasOwn(elsewhere, name) ? elsewhere[name] : undefined);
    if (trail.includes(name)) problem ??= { problem: "circle", of: name };
    else if (value === undefined) problem ??= { problem: "missing", of: name };
    if (problem || value === undefined) return "";
    return value.replace(/(\$?)\$\{([^${}\s]+)\}/g, (all, literal, other) =>
      literal ? all.slice(1) : fill(other, [...trail, name]),
    );
  };
  return [...here.keys()].map((name) => {
    problem = undefined;
    const value = fill(name, []);
    return { name, ...(problem ?? { value }) };
  });
}
