"use client";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { Field, Input } from "@/components/ui/field";
import { continueTo, startAt } from "@/lib/after-sign-in";

/** The name and password of the organisation's own directory. They go to the server, which asks the directory. */
function Directory() {
  const t = useTranslations("auth.organization");
  const words = useTranslations("auth");
  const params = useSearchParams();
  return (
    <AuthForm
      title={t("title")}
      description={t("directoryText")}
      action={words("signIn.action")}
      onSubmit={async ({ user, password }) => {
        const answer = await fetch(`/sso/${encodeURIComponent(params.get("connection") ?? "")}/directory`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ user, password }),
        });
        if (!answer.ok) return { error: { code: "INVALID_EMAIL_OR_PASSWORD", status: answer.status } };
        startAt(continueTo(params.get("next")));
      }}
    >
      <Field label={t("user")}>
        <Input name="user" autoComplete="username" required dir="ltr" autoFocus />
      </Field>
      <Field label={words("password")}>
        <Input name="password" type="password" autoComplete="current-password" required dir="ltr" />
      </Field>
    </AuthForm>
  );
}
export default function DirectoryPage() {
  return (
    <Suspense>
      <Directory />
    </Suspense>
  );
}
