"use client";
import { contract } from "@hirz/contracts";
import { Fingerprint } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { complain } from "@/components/ui/toast";
import { continueTo, startAt } from "@/lib/after-sign-in";
import { useApi } from "@/lib/api";
import { auth } from "@/lib/auth";

function SignIn() {
  const t = useTranslations("auth");
  const router = useRouter();
  const next = useSearchParams().get("next");
  const { data: options } = useApi(contract.organizations.signIn);
  const go = () => startAt(continueTo(next));
  const withPasskey = async () => {
    const result = await auth.signIn.passkey();
    if (result?.error) complain(t("passkeyFailed"));
    else go();
  };
  return (
    <AuthForm
      title={t("signIn.title")}
      action={t("signIn.action")}
      onSubmit={async ({ email = "", password = "" }) => {
        const result = await auth.signIn.email({ email, password });
        if (result.error) return result;
        if ("twoFactorRedirect" in result.data) router.push(`/second-factor?next=${encodeURIComponent(next ?? "/")}`);
        else go();
      }}
      after={
        <div className="grid gap-3">
          <div className="flex items-center gap-3 text-[12px] text-faint before:h-px before:grow before:bg-line after:h-px after:grow after:bg-line">
            {t("or")}
          </div>
          <Button onClick={withPasskey} icon={<Fingerprint className="size-4" />}>
            {t("signIn.passkey")}
          </Button>
          {options?.providers.map((provider) => (
            <Button key={provider} onClick={() => auth.signIn.social({ provider, callbackURL: continueTo(next) })}>
              {t("signIn.with", {
                provider: { google: "Google", github: "GitHub", gitlab: "GitLab" }[provider],
              })}
            </Button>
          ))}
          {options?.signUp !== false && (
            <p className="mt-2 text-muted">
              {t("signIn.new")}{" "}
              <Link href="/sign-up" className="font-medium text-ink underline underline-offset-4">
                {t("signUp.action")}
              </Link>
            </p>
          )}
        </div>
      }
    >
      <Field label={t("email")}>
        <Input name="email" type="email" autoComplete="username webauthn" required dir="ltr" autoFocus />
      </Field>
      <div className="grid gap-1.5">
        <Field label={t("password")}>
          <Input name="password" type="password" autoComplete="current-password" required dir="ltr" />
        </Field>
        <Link
          href="/forgot-password"
          className="justify-self-end text-[13px] text-muted underline underline-offset-4 hover:text-ink"
        >
          {t("forgot.link")}
        </Link>
      </div>
    </AuthForm>
  );
}
export default function SignInPage() {
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}
