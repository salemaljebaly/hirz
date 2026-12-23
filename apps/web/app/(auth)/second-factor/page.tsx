"use client";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { continueTo, startAt } from "@/lib/after-sign-in";
import { auth } from "@/lib/auth";

const ways = ["app", "email", "recovery"] as const;

function SecondFactor() {
  const t = useTranslations("auth.second");
  const next = useSearchParams().get("next");
  const [way, setWay] = useState<(typeof ways)[number]>("app");
  const [refused, setRefused] = useState<string>();
  const change = async (to: (typeof ways)[number]) => {
    const error = to === "email" ? (await auth.twoFactor.sendOtp()).error : null;
    setRefused(error ? (error.code ?? "other") : undefined);
    if (!error) setWay(to);
  };
  return (
    <AuthForm
      key={`${way}/${refused}`}
      before={refused}
      title={t("title")}
      description={t(`${way}.description`)}
      action={t("action")}
      onSubmit={async ({ code = "", trust }) => {
        const input = { code: code.replaceAll(/\s/g, ""), trustDevice: trust === "on" };
        const result = await (way === "app"
          ? auth.twoFactor.verifyTotp(input)
          : way === "email"
            ? auth.twoFactor.verifyOtp(input)
            : auth.twoFactor.verifyBackupCode(input));
        if (result.error) return result;
        startAt(continueTo(next));
      }}
      after={
        <div className="grid justify-items-start gap-1">
          {ways
            .filter((other) => other !== way)
            .map((other) => (
              <Button key={other} look="ghost" size="sm" className="-ms-2.5" onClick={() => change(other)}>
                {t(`${other}.instead`)}
              </Button>
            ))}
        </div>
      }
    >
      <Field label={t("code")}>
        <Input
          name="code"
          required
          autoFocus
          dir="ltr"
          autoComplete="one-time-code"
          inputMode={way === "recovery" ? "text" : "numeric"}
          className="font-mono text-base tracking-widest"
        />
      </Field>
      <Checkbox name="trust" label={t("trust")} />
    </AuthForm>
  );
}
export default function SecondFactorPage() {
  return (
    <Suspense>
      <SecondFactor />
    </Suspense>
  );
}
