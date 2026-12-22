"use client";
import { contract } from "@hirz/contracts";
import { Building2, Fingerprint } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { complain } from "@/components/ui/toast";
import { continueTo, startAt } from "@/lib/after-sign-in";
import { useApi } from "@/lib/api";
import { auth } from "@/lib/auth";
import { Organization, Recovery } from "./organization";

type Way = "password" | "organization" | "recovery";

function SignIn() {
  const t = useTranslations("auth");
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next");
  const [way, setWay] = useState<Way>("password");
  const [email, setEmail] = useState("");
  const [recovered, setRecovered] = useState(false);
  const { data: options } = useApi(contract.organizations.signIn);
  const go = () => startAt(continueTo(next));
  const withPasskey = async () => {
    const result = await auth.signIn.passkey();
    if (result?.error) complain(t("passkeyFailed"));
    else go();
  };
  if (way === "organization")
    return (
      <Organization
        email={email}
        next={continueTo(next)}
        onBack={() => setWay("password")}
        onRecover={(given) => {
          setEmail(given);
          setWay("recovery");
        }}
      />
    );
  if (way === "recovery")
    return (
      <Recovery
        email={email}
        onBack={() => setWay("organization")}
        onDone={(given) => {
          setEmail(given);
          setRecovered(true);
          setWay("password");
        }}
      />
    );
  return (
    <AuthForm
      title={t("signIn.title")}
      action={t("signIn.action")}
      onSubmit={async ({ email = "", password = "" }) => {
        const result = await auth.signIn.email({ email, password });
        if (result.error?.code === "SSO_NEEDED") {
          setEmail(email);
          setWay("organization");
          return;
        }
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
          <Button onClick={() => setWay("organization")} icon={<Building2 className="size-4" />}>
            {t("signIn.organization")}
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
      {recovered && <Notice tone="good">{t("organization.recovered")}</Notice>}
      {params.get("problem") === "sso" && !recovered && <Notice tone="bad">{t("organization.failed")}</Notice>}
      <Field label={t("email")}>
        <Input
          name="email"
          type="email"
          autoComplete="username webauthn"
          defaultValue={email}
          required
          dir="ltr"
          autoFocus
        />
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
