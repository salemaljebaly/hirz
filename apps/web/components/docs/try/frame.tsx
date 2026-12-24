import { MousePointerClick } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

/** Around everything on a page that a reader can play with. */
export function Try({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  const t = useTranslations("docs");
  return (
    <section
      aria-label={title}
      className="my-2 grid grid-cols-[minmax(0,1fr)] gap-4 rounded-2xl border border-line bg-surface p-4 text-[14px] sm:p-5"
    >
      <header className="grid gap-1">
        <p className="flex items-center gap-1.5 text-[12px] font-medium text-brand">
          <MousePointerClick className="size-3.5" aria-hidden />
          {t("tryIt")}
        </p>
        <h3 className="text-[15px] font-semibold">{title}</h3>
        <p className="text-muted">{about}</p>
      </header>
      {children}
    </section>
  );
}
