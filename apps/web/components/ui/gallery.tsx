"use client";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/cn";
import { SearchBox } from "./table";

export type Tile<K extends string> = { key: K; title: string; hint?: ReactNode; icon?: ReactNode };

/** The first letters stand for a service, so nobody else's logo is copied. */
export const Letters = ({ of, className }: { of: string; className?: string }) => (
  <span
    aria-hidden
    dir="ltr"
    className={cn(
      "grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-[12px] font-semibold text-muted",
      className,
    )}
  >
    {(of.match(/[A-Z0-9]/g) ?? [of[0]?.toUpperCase()]).slice(0, 2).join("")}
  </span>
);

/** Many things to choose one from. A few letters find it. */
export function Gallery<K extends string>({
  label,
  tiles,
  onPick,
}: {
  label: string;
  tiles: Tile<K>[];
  onPick: (key: K) => void;
}) {
  const t = useTranslations("common");
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const shown = tiles.filter(({ key, title }) => `${title} ${key}`.toLowerCase().includes(wanted));
  return (
    <div className="grid gap-3">
      {tiles.length > 12 && <SearchBox value={search} onChange={setSearch} label={label} />}
      {!shown.length && <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("noMatch")}</p>}
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label={label}>
        {shown.map(({ key, title, hint, icon }) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => onPick(key)}
              className="flex h-full w-full items-center gap-3 rounded-xl border border-line bg-surface p-3 text-start transition-colors hover:border-line-strong hover:bg-hover"
            >
              {icon ? (
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-muted [&_svg]:size-4"
                >
                  {icon}
                </span>
              ) : (
                <Letters of={title} />
              )}
              <span className="grid min-w-0">
                <span className="line-clamp-2 font-medium">{title}</span>
                {hint && <span className="truncate text-[13px] text-muted">{hint}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
