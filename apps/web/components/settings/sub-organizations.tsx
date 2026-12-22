"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Setting } from "@/components/ui/parts";
import { useAdvanced } from "@/lib/advanced";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange } from "@/lib/api";
import { useSession } from "@/lib/session";

/** Organisations below this one: own people and projects, under the same roof. */
export function SubOrganizations() {
  const t = useTranslations("settings.subs");
  const common = useTranslations("common");
  const { organization } = useSession();
  const [advanced] = useAdvanced();
  const { data } = useApi(contract.organizations.subs);
  const create = useChange(contract.organizations.create, { onDone: () => startAt("/") });
  const enter = useChange(contract.organizations.enter, { onDone: () => startAt("/") });
  if (organization.parentId || (!advanced && !data?.items.length)) return null;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    create.mutate({ body: { name, timeZone: organization.timeZone, parent: true } });
  };
  return (
    <Setting title={t("title")} description={t("text")}>
      {!!data?.items.length && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((sub) => (
            <li key={sub.id} className="flex items-center gap-3 px-3 py-2">
              <span className="font-medium">{sub.name}</span>
              <span className="text-[13px] text-muted">{t("members", { count: sub.members })}</span>
              <Button size="sm" className="ms-auto" onClick={() => enter.mutate({ organization: sub.id })}>
                {t("enter")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <Field label={t("name")} className="grow sm:max-w-xs">
          <Input name="name" required maxLength={100} />
        </Field>
        <Button type="submit" busy={create.isPending}>
          {common("create")}
        </Button>
      </form>
    </Setting>
  );
}
