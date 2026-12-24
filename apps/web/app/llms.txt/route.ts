import { type Group, pages } from "@/lib/docs/pages";
import { aboutOf, everyDoc, readDoc, textHref } from "@/lib/docs/read";
import messages from "@/messages/en.json";

export const dynamic = "force-static";
/** What an agent reads first, in the form of https://llmstxt.org: every page with one line about it. */
export function GET() {
  const line = (doc: NonNullable<ReturnType<typeof readDoc>>) => `- [${doc.title}](${textHref(doc)}): ${aboutOf(doc)}`;
  const listed = Object.entries(pages).map(
    ([group, slugs]) =>
      `## ${messages.docs.groups[group as Group]}\n\n${slugs.map((slug) => line(readDoc(slug)!)).join("\n")}`,
  );
  const known = new Set<string>(Object.values(pages).flat());
  const rest = everyDoc().filter(({ slug }) => !known.has(slug));
  const text = [
    "# Hirz",
    "> An open-source secrets manager for people, machines and agents. It keeps secrets, files, encryption keys and certificates encrypted, hands them to programs, and lets agents use a credential without seeing it.",
    [
      "Good to know before you use it:",
      "",
      "- Start a program with its secrets: `hirz run -- <program>`. Do not write values into files or into the code.",
      "- Values are covered unless somebody asks for them with `--reveal`. Do not print them.",
      "- An agent should start behind the proxy with `hirz with <bundle> -- <program>`. It then never holds a credential.",
      "- `--json` gives answers for programs, and the number a command ends with always means the same.",
      "- The addresses here are on this server. Each page has its text at its address with `.md` at the end.",
      "- [All pages in one file](/llms-full.txt)",
      "- [The API as OpenAPI](/openapi.json), and as tools for agents at `/mcp`",
      "- The pages in Arabic have `ar/` in front of their name, such as [`/docs/ar/index.md`](/docs/ar/index.md)",
    ].join("\n"),
    ...listed,
    `## Optional\n\n${rest.map(line).join("\n")}`,
  ];
  return new Response(`${text.join("\n\n")}\n`);
}
