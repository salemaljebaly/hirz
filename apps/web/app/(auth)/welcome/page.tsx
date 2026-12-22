"use client";
import { contract } from "@hirz/contracts";
import { ArrowRight, LogOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange } from "@/lib/api";
import { auth } from "@/lib/auth";

export default function WelcomePage() {
  const t = useTranslations("auth.welcome");
  const shell = useTranslations("shell");
  const { data } = useApi(contract.organizations.list);
  const go = () => startAt("/");
  const create = useChange(contract.organizations.create, { onDone: go });
  const enter = useChange(contract.organizations.enter, { onDone: go });
  const others = data?.items ?? [];
  return (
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
          {others.length > 0 && (
            <div className="grid gap-2">
              <h2 className="text-[13px] text-muted">{t("yours")}</h2>
              {others.map((item) => (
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
  );
}
