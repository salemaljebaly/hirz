import { everyDoc, textHref } from "@/lib/docs/read";

export const dynamic = "force-static";
/** Every page in English, one after the other, for a program that wants to read all of it at once. */
export const GET = () =>
  new Response(
    everyDoc()
      .map((doc) => `<!-- ${textHref(doc)} -->\n\n${doc.source.trim()}\n`)
      .join("\n"),
  );
