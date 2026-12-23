"use client";
import { Dialog } from "@base-ui/react/dialog";
import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { hrefOf, pages } from "@/lib/docs/pages";

export type Titles = Record<string, string>;

function List({ titles }: { titles: Titles }) {
  const t = useTranslations("docs");
  const pathname = usePathname();
  return (
    <nav aria-label={t("title")} className="grid gap-6 text-[13px]">
      {Object.entries(pages).map(([group, slugs]) => (
        <div key={group} className="grid gap-0.5">
          <h2 className="px-2.5 pb-1 font-semibold">{t(`groups.${group as keyof typeof pages}`)}</h2>
          {slugs.map((slug) => {
            const href = hrefOf(slug);
            const inside = (slug === "api" || slug === "decisions") && pathname.startsWith(`${href}/`);
            const current = pathname === href || inside;
            return (
              <Link
                key={slug}
                href={href as "/"}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "rounded-lg px-2.5 py-1.5 transition-colors hover:bg-hover",
                  current ? "bg-hover font-medium" : "text-muted hover:text-ink",
                )}
              >
                <span dir="ltr">{titles[slug]}</span>
              </Link>
            );
          })}
        </div>
      ))}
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
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40" />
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
