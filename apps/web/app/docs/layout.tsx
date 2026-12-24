import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { DocsFinder, DocsSearch } from "@/components/docs/finder";
import { OtherLanguage } from "@/components/docs/language";
import { DocsMenu, DocsNavigation } from "@/components/docs/navigation";
import { PreferenceItems } from "@/components/shell/preferences";
import { IconButton } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";
import { Menu } from "@/components/ui/menu";
import { inOrder } from "@/lib/docs/pages";
import { readDoc } from "@/lib/docs/read";

export default async function DocsLayout({ children }: { children: ReactNode }) {
  const [t, locale] = await Promise.all([getTranslations(), getLocale()]);
  const titles = Object.fromEntries(inOrder.map((slug) => [slug, readDoc(slug, locale)?.title ?? slug]));
  return (
    <>
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-raised focus:px-3 focus:py-2"
      >
        {t("shell.skip")}
      </a>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-page/90 px-4 backdrop-blur">
        <DocsMenu titles={titles} />
        <Link href={"/docs" as "/"} className="flex grow items-center gap-2 font-semibold">
          <Mark className="size-5" />
          Hirz <span className="hidden font-normal text-muted sm:inline">{t("docs.title")}</span>
        </Link>
        <DocsSearch />
        <OtherLanguage />
        <Menu trigger={<IconButton label={t("auth.preferences")} icon={<SlidersHorizontal className="size-4" />} />}>
          <PreferenceItems />
        </Menu>
        <Link href="/" className="rounded-lg px-2.5 py-1.5 whitespace-nowrap hover:bg-hover">
          {t("docs.dashboard")}
        </Link>
      </header>
      <div className="mx-auto max-w-7xl lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] overflow-y-auto border-e border-line px-3 py-6 lg:block">
          <DocsNavigation titles={titles} />
        </aside>
        {children}
      </div>
      <DocsFinder />
    </>
  );
}
