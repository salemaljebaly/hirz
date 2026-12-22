"use client";
import { Minus, PencilLine, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/parts";

type Change = {
  kind: "create" | "update" | "delete";
  name: string;
  path: string;
  environment?: string;
};
const icons = {
  create: [Plus, "text-good"],
  update: [PencilLine, "text-warn"],
  delete: [Minus, "text-bad"],
} as const;

/** The same list wherever somebody looks before they apply. */
export function Changes({ changes }: { changes: Change[] }) {
  const t = useTranslations("secrets.changes");
  if (!changes.length) return <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("none")}</p>;
  return (
    <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line">
      {changes.map((change) => {
        const [Icon, color] = icons[change.kind];
        return (
          <li
            key={`${change.environment}${change.path}${change.name}${change.kind}`}
            className="flex items-center gap-2.5 px-3 py-2"
          >
            <Icon className={`size-3.5 shrink-0 ${color}`} aria-hidden />
            <span className="sr-only">{t(change.kind)}</span>
            <span dir="ltr" className="truncate font-mono text-[13px]">
              {change.path === "/" ? "" : `${change.path}/`}
              {change.name}
            </span>
            {change.environment && (
              <Badge className="ms-auto">
                <span dir="ltr">{change.environment}</span>
              </Badge>
            )}
          </li>
        );
      })}
    </ul>
  );
}
