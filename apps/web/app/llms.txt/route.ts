import { everyDoc } from "@/lib/docs/read";

export const dynamic = "force-static";
/** What an agent reads first: every page with one line about it. */
export function GET() {
  const lines = everyDoc().map(({ slug, title, tokens }) => {
    const about = tokens.find((one) => one.type === "paragraph");
    const first = about && "text" in about ? String(about.text).split(/(?<=\.)\s/)[0] : "";
    return `- [${title}](/docs/${slug || "index"}.md): ${first}`;
  });
  return new Response(`# Hirz\n\n> Secrets for people, machines and agents.\n\n${lines.join("\n")}\n`);
}
