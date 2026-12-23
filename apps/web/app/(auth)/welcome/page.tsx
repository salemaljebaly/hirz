"use client";
import { contract } from "@hirz/contracts";
import { ArrowRight, LogOut, ServerCog } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange } from "@/lib/api";
import { auth } from "@/lib/auth";
import { useDates } from "@/lib/format";

export default function WelcomePage() {
  const t = useTranslations("auth.welcome");
  const shell = useTranslations("shell");
  const { data } = useApi(contract.organizations.list);
  const go = () => startAt("/");
  const create = useChange(contract.organizations.create, { onDone: go });
  const enter = useChange(contract.organizations.enter, { onDone: go });
  const reopen = useChange(contract.organizations.reopen);
  const { data: session } = useApi(contract.organizations.session);
  const { day } = useDates();
  const open = data?.items.filter((item) => item.state === "open") ?? [];
  const stopped = data?.items.filter((item) => item.state !== "open") ?? [];
  return (
    <>
      {stopped.map((item) => (
        <Notice
          key={item.id}
          tone="warn"
          action={
            item.state === "closed" &&
            item.role === "owner" && (
              <Button size="sm" busy={reopen.isPending} onClick={() => reopen.mutate({ organization: item.id })}>
                {t("reopen")}
              </Button>
            )
          }
        >
          {item.deletedAt
            ? t("closed", { name: item.name, date: day(item.deletedAt) })
            : t("suspended", { name: item.name, reason: item.reason ?? "" })}
        </Notice>
      ))}
      <AuthForm
        title={t("title")}
        description={t("description")}
        action={t("action")}
        onSubmit={async ({ name = "" }) => {
          await create
            .mutateAsync({
              body: { name, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
            })
            .catch(() => {});
        }}
        after={
          <div className="grid gap-4">
            {open.length > 0 && (
              <div className="grid gap-2">
                <h2 className="text-[13px] text-muted">{t("yours")}</h2>
                {open.map((item) => (
                  <Button
                    key={item.id}
                    onClick={() => enter.mutate({ organization: item.id })}
                    className="justify-between"
                  >
                    {item.name}
                    <ArrowRight className="flip size-4" aria-hidden />
                  </Button>
                ))}
              </div>
            )}
            {session?.administrator && (
              <Link href="/server" className="flex items-center gap-2 text-muted hover:text-ink">
                <ServerCog className="size-4" aria-hidden />
                {shell("server")}
              </Link>
            )}
            <Button
              look="ghost"
              size="sm"
              className="-ms-2.5 justify-self-start"
              icon={<LogOut className="flip size-4" />}
              onClick={() => auth.signOut().then(() => startAt("/sign-in"))}
            >
              {shell("signOut")}
            </Button>
          </div>
        }
      >
        <Field label={t("name")} hint={t("hint")}>
          <Input name="name" required maxLength={100} autoComplete="organization" autoFocus />
        </Field>
      </AuthForm>
    </>
  );
}
