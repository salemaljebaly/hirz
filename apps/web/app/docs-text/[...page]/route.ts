import { textOf } from "@/lib/docs/read";

/** A page as the text it was written in, for agents and other programs: `/docs/agents.md`. */
export async function GET(_: Request, { params }: { params: Promise<{ page: string[] }> }) {
  const slug = (await params).page.join("/").replace(/\.md$/, "");
  const text = textOf(slug === "index" ? "" : slug);
  return text === undefined
    ? new Response("There is no such page.\n", { status: 404 })
    : new Response(text, { headers: { "content-type": "text/markdown; charset=utf-8" } });
}
