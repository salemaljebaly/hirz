import { Bot, Building2, KeyRound, Terminal } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { hrefOf } from "@/lib/docs/pages";
import { DocsSearch } from "./finder";

const ways = [
  { key: "app", slug: "secrets", icon: Terminal },
  { key: "agents", slug: "agents", icon: Bot },
  { key: "keys", slug: "rotations", icon: KeyRound },
  { key: "run", slug: "self-hosting", icon: Building2 },
] as const;

/** The beginning of the documentation: a search, and four ways to go on. */
export async function Hero() {
  const t = await getTranslations("docs.hero");
  return (
    <header className="mb-10 grid gap-6 rounded-3xl border border-line bg-surface px-5 py-9 sm:px-9">
      <div className="grid gap-2">
        <p className="text-3xl font-semibold ltr:tracking-tight sm:text-4xl">{t("title")}</p>
        <p className="max-w-xl text-[16px] text-muted">{t("about")}</p>
      </div>
      <DocsSearch large />
      <ul className="grid gap-3 sm:grid-cols-2">
        {ways.map(({ key, slug, icon: Icon }) => (
          <li key={key}>
            <Link
              href={hrefOf(slug) as "/"}
              className="group flex h-full gap-3 rounded-xl border border-line bg-page p-4 transition-colors hover:border-brand"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
                <Icon className="size-4.5" aria-hidden />
              </span>
              <span className="grid gap-0.5">
                <span className="font-semibold">{t(`ways.${key}.title`)}</span>
                <span className="text-[13px] text-muted">{t(`ways.${key}.about`)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </header>
  );
}
