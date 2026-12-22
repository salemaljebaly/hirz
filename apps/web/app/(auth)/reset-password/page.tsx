"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { auth } from "@/lib/auth";

function ResetPassword() {
  const t = useTranslations("auth");
  const router = useRouter();
  const token = useSearchParams().get("token");
  if (!token)
    return (
      <div className="grid gap-5">
        <Notice tone="bad">{t("problems.INVALID_TOKEN")}</Notice>
        <Link href="/forgot-password" className="underline underline-offset-4">
          {t("forgot.action")}
        </Link>
      </div>
    );
  return (
    <AuthForm
      title={t("reset.title")}
      description={t("reset.description")}
      action={t("reset.action")}
      onSubmit={async ({ password = "" }) => {
        const result = await auth.resetPassword({ newPassword: password, token });
        if (result.error) return result;
        say(t("reset.done"));
        router.replace("/sign-in");
      }}
    >
      <Field label={t("reset.password")} hint={t("passwordHint")}>
        <Input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={200}
          dir="ltr"
          autoFocus
        />
      </Field>
    </AuthForm>
  );
}
export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPassword />
    </Suspense>
  );
}
