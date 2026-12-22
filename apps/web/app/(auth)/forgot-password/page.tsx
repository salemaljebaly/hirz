"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { auth } from "@/lib/auth";

export default function ForgotPasswordPage() {
  const t = useTranslations("auth");
  const [sent, setSent] = useState(false);
  const back = (
    <Link href="/sign-in" className="text-muted underline underline-offset-4 hover:text-ink">
      {t("backToSignIn")}
    </Link>
  );
  if (sent)
    return (
      <div className="grid gap-5">
        <Notice tone="good">{t("forgot.sent")}</Notice>
        {back}
      </div>
    );
  return (
    <AuthForm
      title={t("forgot.title")}
      description={t("forgot.description")}
      action={t("forgot.action")}
      onSubmit={async ({ email = "" }) => {
        const result = await auth.requestPasswordReset({ email, redirectTo: "/reset-password" });
        if (result.error) return result;
        setSent(true);
      }}
      after={back}
    >
      <Field label={t("email")}>
        <Input name="email" type="email" autoComplete="email" required dir="ltr" autoFocus />
      </Field>
    </AuthForm>
  );
}
