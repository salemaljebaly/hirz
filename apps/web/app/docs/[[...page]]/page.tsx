import { ArrowLeft, ArrowRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { A, headings } from "@/components/docs/elements";
import { Hero } from "@/components/docs/hero";
import { Outline } from "@/components/docs/outline";
import { areas, Reference, routesOf } from "@/components/docs/reference";
import { Setup } from "@/components/docs/setup";
import { piecesOf, Text } from "@/components/docs/text";
import { PageTools } from "@/components/docs/tools";
import { Notice } from "@/components/ui/parts";
import { cn } from "@/lib/cn";
import { canFill } from "@/lib/docs/fill";
import { groupOf, hrefOf, inOrder } from "@/lib/docs/pages";
import { aboutOf, type Doc, follow, type Heading, readDoc, textHref } from "@/lib/docs/read";

type Props = { params: Promise<{ page?: string[] }> };

async function find({ params }: Props) {
  const slug = ((await params).page ?? []).join("/");
  const area = slug.startsWith("api/") ? slug.slice(4) : undefined;
  if (area && areas.includes(area)) return { slug, area, title: area };
  const doc = readDoc(slug, await getLocale());
  if (!doc) notFound();
  return { slug, doc, title: doc.title };
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  const { title, doc } = await find(props);
  return { title, ...(doc && { description: aboutOf(doc) }), robots: { index: true } };
}

/** The headings for the list beside the page. */
function partsOf(doc: Doc) {
  return [...piecesOf(doc.tokens)]
    .flatMap((piece) => (piece.kind === "block" ? [piece.token] : []))
    .filter((one): one is Heading => one.type === "heading" && one.depth === 2)
    .map(({ text, anchor }) => ({ title: text.replaceAll("`", ""), anchor }));
}

export default async function DocsPage(props: Props) {
  const [t, locale] = await Promise.all([getTranslations("docs"), getLocale()]);
  const { slug, area, doc, title } = await find(props);
  const parts = area
    ? routesOf(area).map(([name, route]) => ({ title: route.summary.replaceAll("`", ""), anchor: name }))
    : partsOf(doc!);
  const at = inOrder.indexOf(slug);
  const beside = [at > 0 && inOrder[at - 1], at >= 0 && inOrder[at + 1]] as const;
  const language = doc?.language ?? "en";
  const mine = doc?.tokens.some((one) => one.type === "code" && canFill(one.text));
  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_15rem]">
      <main id="content" className="min-w-0 px-4 py-8 sm:px-10">
        <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-5">
          {slug === "" ? (
            <Hero />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-brand">{t(`groups.${groupOf(area ? "api" : slug)}`)}</p>
              {doc && <PageTools href={textHref(doc)} />}
            </div>
          )}
          {language !== locale && <Notice>{t("onlyEnglish")}</Notice>}
          {mine && slug !== "" && <Setup />}
          <article
            dir={language === "ar" ? "rtl" : "ltr"}
            lang={language}
            className={cn(
              "grid grid-cols-[minmax(0,1fr)] gap-4 text-[15px]",
              language === "ar" ? "leading-loose" : "leading-relaxed",
            )}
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
              <ul dir="ltr" className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                {areas.map((one) => (
                  <li key={one} className="flex items-baseline justify-between gap-2 border-b border-line pb-2">
                    <A href={`/docs/api/${one}`}>{one}</A>
                    <span className="text-[13px] text-muted">{routesOf(one).length}</span>
                  </li>
                ))}
              </ul>
            )}
          </article>
          <nav aria-label={t("beside")} className="mt-8 flex gap-3 border-t border-line pt-6">
            {beside.map(
              (one, i) =>
                typeof one === "string" && (
                  <Link
                    key={one}
                    href={hrefOf(one) as "/"}
                    className={cn(
                      "flex max-w-[48%] items-center gap-3 rounded-xl border border-line px-4 py-3 transition-colors hover:border-line-strong",
                      i && "ms-auto text-end",
                    )}
                  >
                    {!i && <ArrowLeft className="flip size-4 shrink-0 text-muted" aria-hidden />}
                    <span className="grid min-w-0">
                      <span className="text-[12px] text-muted">{t(i ? "next" : "before")}</span>
                      <bdi className="font-medium">{readDoc(one, locale)?.title}</bdi>
                    </span>
                    {!!i && <ArrowRight className="flip size-4 shrink-0 text-muted" aria-hidden />}
                  </Link>
                ),
            )}
          </nav>
        </div>
      </main>
      {parts.length > 1 && (
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] overflow-y-auto px-4 py-8 text-[13px] xl:block">
          <Outline label={t("onPage")} parts={parts} />
        </aside>
      )}
    </div>
  );
}
