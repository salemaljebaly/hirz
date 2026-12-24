"use client";
import { ChevronDown, Server } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { type Mine, nobody, projectOf, serverOf } from "@/lib/docs/fill";

const key = "hirz-docs-mine";
let last: { text: string | null; mine: Mine } = { text: null, mine: nobody };
/** The same object as long as nothing changed, or React would draw for ever. */
function read(): Mine {
  const text = localStorage.getItem(key);
  if (text === last.text) return last.mine;
  try {
    last = { text, mine: { ...nobody, ...JSON.parse(text ?? "{}") } };
  } catch {
    last = { text, mine: nobody };
  }
  return last.mine;
}
const subscribe = (listener: () => void) => {
  addEventListener(key, listener);
  addEventListener("storage", listener);
  return () => {
    removeEventListener(key, listener);
    removeEventListener("storage", listener);
  };
};
/** The server and the project of the reader. They stay in this browser. */
export const useMine = () => useSyncExternalStore(subscribe, read, () => nobody);
const change = (part: Partial<Mine>) => {
  localStorage.setItem(key, JSON.stringify({ ...read(), ...part }));
  dispatchEvent(new Event(key));
};

/** Two fields that put the reader's own server and project into every command of the documentation. */
export function Setup({ open }: { open?: boolean }) {
  const t = useTranslations("docs.mine");
  const mine = useMine();
  return (
    <details open={open} className="group/mine rounded-xl border border-line bg-surface text-[14px]">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-4 py-2.5 hover:bg-hover [&::-webkit-details-marker]:hidden">
        <Server className="size-4 shrink-0 text-brand" aria-hidden />
        <span className="grow font-medium">{t("title")}</span>
        {(mine.server || mine.project) && (
          <bdi className="hidden truncate font-mono text-[12px] text-muted sm:block">
            {[serverOf(mine.server), projectOf(mine.project)].filter(Boolean).join(" · ")}
          </bdi>
        )}
        <ChevronDown
          className="size-4 shrink-0 text-faint transition-transform group-open/mine:rotate-180"
          aria-hidden
        />
      </summary>
      <p className="px-4 pt-1 pb-3 text-muted">{t("about")}</p>
      <div className="fields px-4 pb-4">
        <Field
          label={t("server")}
          hint={
            <Button look="ghost" size="sm" className="-ms-2.5" onClick={() => change({ server: location.origin })}>
              {t("here")}
            </Button>
          }
          error={mine.server && !serverOf(mine.server) ? t("noAddress") : undefined}
        >
          <Input
            dir="ltr"
            value={mine.server}
            placeholder="https://hirz.example.com"
            onChange={(e) => change({ server: e.target.value })}
          />
        </Field>
        <Field
          label={t("project")}
          hint={t("projectHint")}
          error={mine.project && !projectOf(mine.project) ? t("noProject") : undefined}
        >
          <Input
            dir="ltr"
            value={mine.project}
            placeholder="shop"
            onChange={(e) => change({ project: e.target.value })}
          />
        </Field>
      </div>
    </details>
  );
}
