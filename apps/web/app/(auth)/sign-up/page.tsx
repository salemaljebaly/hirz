"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { Field, Input } from "@/components/ui/field";
import { continueTo, startAt } from "@/lib/after-sign-in";
import { auth } from "@/lib/auth";

export default function SignUpPage() {
  const t = useTranslations("auth");
  const [sentTo, setSentTo] = useState<string>();
  if (sentTo)
    return (
      <div className="grid gap-1" role="status">
        <h1 className="text-xl font-semibold tracking-tight">{t("confirm.title")}</h1>
        <p className="text-muted">{t.rich("confirm.text", { email: () => <bdi dir="ltr">{sentTo}</bdi> })}</p>
      </div>
    );
  return (
    <AuthForm
      title={t("signUp.title")}
      description={t("signUp.description")}
      action={t("signUp.action")}
      onSubmit={async ({ name = "", email = "", password = "" }) => {
        // The installation puts it behind the #, where no log on the way sees it.
        const code = new URLSearchParams(location.hash.slice(1)).get("setup");
        const result = await auth.signUp.email(
          { name, email, password, callbackURL: continueTo(null) },
          code ? { headers: { "x-hirz-setup-code": code } } : undefined,
        );
        if (result.error) return result;
        // Without a session the address has to be confirmed first.
        if (!result.data.token) return setSentTo(email);
        startAt(continueTo(null));
      }}
      after={
        <p className="text-muted">
          {t("signUp.have")}{" "}
          <Link href="/sign-in" className="font-medium text-ink underline underline-offset-4">
            {t("signIn.action")}
          </Link>
        </p>
      }
    >
      <Field label={t("name")}>
        <Input name="name" autoComplete="name" required maxLength={100} autoFocus />
      </Field>
      <Field label={t("email")}>
        <Input name="email" type="email" autoComplete="email" required dir="ltr" />
      </Field>
      <Field label={t("password")} hint={t("passwordHint")}>
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={200}
          dir="ltr"
        />
      </Field>
    </AuthForm>
  );
}
