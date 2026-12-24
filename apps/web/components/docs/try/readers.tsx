"use client";
import { ArrowDown, Lock, LockOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { Try } from "./frame";
import { Switch } from "./switch";

const chain = ["root", "organisation", "project", "value"] as const;

/** Give somebody a copy of the database, the root key or both, and see what they can open. */
export function WhoReads() {
  const t = useTranslations("docs.readers");
  const [database, setDatabase] = useState(true);
  const [root, setRoot] = useState(false);
  const all = database && root;
  return (
    <Try title={t("title")} about={t("about")}>
      <div className="grid gap-3 rounded-xl bg-sunken p-4">
        <Switch label={t("database")} on={database} onChange={setDatabase} />
        <Switch label={t("rootKey")} on={root} onChange={setRoot} />
      </div>
      <ol className="grid justify-items-stretch gap-1">
        {chain.map((one) => {
          const has = one === "root" ? root : database;
          const open = one === "root" ? root : all;
          const Icon = open ? LockOpen : Lock;
          return (
            <li key={one} className="grid justify-items-center gap-1">
              {one !== "root" && <ArrowDown className={cn("size-4", all ? "text-good" : "text-faint")} aria-hidden />}
              <div
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-300",
                  open
                    ? "border-good/40 bg-good-soft"
                    : has
                      ? "border-line-strong bg-page"
                      : "border-dashed border-line",
                )}
              >
                <Icon className={cn("size-4 shrink-0", open ? "text-good" : "text-muted")} aria-hidden />
                <span className="grow font-medium">{t(`chain.${one}`)}</span>
                <span className={cn("text-[13px]", open ? "text-good" : "text-muted")}>
                  {t(open ? "opens" : has ? "sealed" : "missing")}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <p role="status" className={cn("font-medium", all ? "text-bad" : "text-good")}>
        {t(all ? "everything" : database ? "onlyDatabase" : root ? "onlyRoot" : "neither")}
      </p>
    </Try>
  );
}
