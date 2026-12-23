/**
 * Which commands pass. `only` is what may be relied on: whatever is not on it
 * is refused, also what cannot be read clearly. `never` stops mistakes, and
 * somebody who tries can walk around it.
 */
export type CommandRules = { only: readonly string[]; never: readonly string[] };
export type CommandShape = "terminal" | "statements" | "requests";

const plain = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
/** In a shell a star stands for no character that begins another command or a file, and a new line begins one too. */
const pattern = (text: string, star: string, gap: string) =>
  new RegExp(`^${text.trim().split(/\s+/).map(plain).join(gap).replaceAll("*", star)}$`, "is");
const fits = (list: readonly string[], text: string, star: string, gap = "\\s+") =>
  list.find((one) => {
    // `SELECT *` is about `SELECT` alone too.
    const short = /^(.*\S)\s+\*$/s.exec(one)?.[1];
    return pattern(one, star, gap).test(text) || (short !== undefined && pattern(short, star, gap).test(text));
  });

/**
 * Every `;` ends a statement here, also one inside a text. Databases disagree
 * about where a text ends, so whoever tried to hide a statement in one would
 * find a way. Comments are only taken off where a statement begins, because
 * MySQL runs what is in some of them.
 */
export function statementsIn(text: string): string[] {
  const found: string[] = [];
  for (let one of text.split(";")) {
    for (;;) {
      const next = one
        .replace(/^\s+/, "")
        .replace(/^\/\*(?![!+M])[\s\S]*?\*\//, "")
        .replace(/^--[^\n]*(\n|$)/, "");
      if (next === one) break;
      one = next;
    }
    if (one.trim()) found.push(one.trim());
  }
  return found;
}

/** Why it does not pass, or nothing when it does. */
export function refusal({ only, never }: CommandRules, shape: CommandShape, text: string): string | undefined {
  if (!only.length && !never.length) return;
  const command = text.trim();
  const pieces = shape === "statements" ? statementsIn(command) : [command];
  const parts = shape === "terminal" ? command.split(/[;&|\n\r(){}`]|\$\(/).map((part) => part.trim()) : pieces;
  const no = [command, ...parts].map((part) => part && fits(never, part, ".*")).find(Boolean);
  if (no) return `“${no}” is not allowed here.`;
  if (!only.length) return;
  const star = shape === "terminal" ? "[^;&|<>(){}`$\\\\\\n\\r]*" : ".*";
  const gap = shape === "terminal" ? "[ \\t]+" : undefined;
  if (pieces.length && pieces.every((piece) => fits(only, piece, star, gap))) return;
  return `Only these commands are allowed here: ${only.join(", ")}.`;
}
