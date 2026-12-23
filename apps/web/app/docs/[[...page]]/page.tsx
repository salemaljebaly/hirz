import type { Tokens } from "marked";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { areas, Reference, routesOf } from "@/components/docs/reference";
import { A, headings, Text } from "@/components/docs/text";
import { anchorOf, hrefOf, inOrder } from "@/lib/docs/pages";
import { follow, readDoc } from "@/lib/docs/read";

type Props = { params: Promise<{ page?: string[] }> };
type Heading = { title: string; anchor: string };

async function find({ params }: Props) {
  const slug = ((await params).page ?? []).join("/");
  const area = slug.startsWith("api/") ? slug.slice(4) : undefined;
  if (area && areas.includes(area)) return { slug, area, title: area };
  const doc = readDoc(slug);
  if (!doc) notFound();
  return { slug, doc, title: doc.title };
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  const { title } = await find(props);
  return { title, robots: { index: true } };
}

export default async function DocsPage(props: Props) {
  const t = await getTranslations("docs");
  const { slug, area, doc, title } = await find(props);
  const parts: Heading[] = area
    ? routesOf(area).map(([name, route]) => ({ title: route.summary.replaceAll("`", ""), anchor: name }))
    : doc!.tokens
        .filter((one): one is Tokens.Heading => one.type === "heading" && one.depth === 2)
        .map(({ text }) => ({ title: text.replaceAll("`", ""), anchor: anchorOf(text) }));
  const at = inOrder.indexOf(slug);
  const beside = [at > 0 && inOrder[at - 1], at >= 0 && inOrder[at + 1]] as const;
  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_14rem]">
      <main id="content" className="min-w-0 px-4 py-8 sm:px-10">
        {/* The documentation is in English in every language of the dashboard. */}
        <article
          dir="ltr"
          lang="en"
          className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-4 text-[15px] leading-relaxed"
        >
          {area ? (
            <>
              <h1 className={headings[1]}>{title}</h1>
              <Reference area={area} />
            </>
          ) : (
            <Text tokens={doc!.tokens} follow={(href) => follow(doc!, href)} />
          )}
          {slug === "api" && (
            <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {areas.map((one) => (
                <li key={one} className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                  <A href={`/docs/api/${one}`}>{one}</A>
                  <span className="text-[13px] text-muted">{routesOf(one).length}</span>
                </li>
              ))}
            </ul>
          )}
        </article>
        <nav aria-label={t("beside")} className="mx-auto mt-12 flex max-w-3xl gap-3 border-t border-line pt-6">
          {beside.map(
            (one, i) =>
              typeof one === "string" && (
                <Link
                  key={one}
                  href={hrefOf(one) as "/"}
                  className={`grid max-w-[48%] rounded-xl border border-line px-4 py-3 hover:border-line-strong ${i ? "ms-auto text-end" : ""}`}
                >
                  <span className="text-[12px] text-muted">{t(i ? "next" : "before")}</span>
                  <span dir="ltr" className="font-medium">
                    {readDoc(one)?.title}
                  </span>
                </Link>
              ),
          )}
        </nav>
      </main>
      {parts.length > 1 && (
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] overflow-y-auto px-4 py-8 text-[13px] xl:block">
          <nav aria-label={t("onPage")} className="grid gap-2">
            <h2 className="font-semibold">{t("onPage")}</h2>
            {parts.map(({ title, anchor }) => (
              <a key={anchor} href={`#${anchor}`} dir="ltr" className="text-start text-muted hover:text-ink">
                {title}
              </a>
            ))}
          </nav>
        </aside>
      )}
    </div>
  );
}
