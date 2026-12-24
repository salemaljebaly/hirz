"use client";
import { Dialog } from "@base-ui/react/dialog";
import {
  BadgeCheck,
  BookOpen,
  Bot,
  ChevronDown,
  KeyRound,
  Menu,
  PlugZap,
  Rocket,
  Server,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { type Group, hrefOf, pages } from "@/lib/docs/pages";

export type Titles = Record<string, string>;

const icons: Record<Group, typeof Rocket> = {
  start: Rocket,
  use: PlugZap,
  agents: Bot,
  keys: KeyRound,
  certificates: BadgeCheck,
  people: Users,
  run: Server,
  more: BookOpen,
};

function List({ titles }: { titles: Titles }) {
  const t = useTranslations("docs");
  const pathname = usePathname();
  const isCurrent = (slug: string) =>
    pathname === hrefOf(slug) || ((slug === "api" || slug === "decisions") && pathname.startsWith(`${hrefOf(slug)}/`));
  return (
    <nav aria-label={t("title")} className="grid gap-1 text-[13px]">
      {(Object.keys(pages) as Group[]).map((group) => {
        const slugs: readonly string[] = pages[group];
        const Icon = icons[group];
        const here = slugs.some(isCurrent);
        return (
          // The key opens the group of a page that somebody comes to, and leaves the others as they are.
          <details key={`${group} ${here}`} open={here || group === "start"} className="group/part">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2.5 py-2 font-semibold hover:bg-hover [&::-webkit-details-marker]:hidden">
              <Icon className={cn("size-4", here ? "text-brand" : "text-muted")} aria-hidden />
              <span className="grow">{t(`groups.${group}`)}</span>
              <ChevronDown
                className="size-3.5 text-faint transition-transform group-open/part:rotate-180"
                aria-hidden
              />
            </summary>
            <ul className="ms-4.5 mt-0.5 mb-3 grid border-s border-line">
              {slugs.map((slug) => (
                <li key={slug}>
                  <Link
                    href={hrefOf(slug) as "/"}
                    aria-current={isCurrent(slug) ? "page" : undefined}
                    className={cn(
                      "-ms-px block border-s-2 py-1.5 ps-3.5 transition-colors",
                      isCurrent(slug)
                        ? "border-brand font-medium"
                        : "border-transparent text-muted hover:border-line-strong hover:text-ink",
                    )}
                  >
                    <bdi>{titles[slug]}</bdi>
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </nav>
  );
}
export const DocsNavigation = (props: { titles: Titles }) => <List {...props} />;

/** The same list on a small screen. */
export function DocsMenu(props: { titles: Titles }) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page closes the drawer
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div className="lg:hidden">
      <IconButton label={t("menu")} onClick={() => setOpen(true)} icon={<Menu className="size-4" />} />
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="overlay" />
          <Dialog.Popup className="fixed inset-y-0 start-0 z-40 w-72 max-w-[85vw] overflow-y-auto border-e border-line bg-page p-4">
            <Dialog.Title className="sr-only">{t("menu")}</Dialog.Title>
            <Dialog.Close
              render={<IconButton label={t("closeMenu")} icon={<X className="size-4" />} />}
              className="mb-2"
            />
            <List {...props} />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
