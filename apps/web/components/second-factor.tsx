"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { refresh } from "@/lib/api";
import { auth } from "@/lib/auth";
import { AuthForm } from "./auth-form";
import { Button } from "./ui/button";
import { CopyBlock } from "./ui/copy";
import { Field, Input } from "./ui/field";
import { Code, Notice } from "./ui/parts";

/** Password, then the picture and the first code, then the recovery codes. Nothing is on before the code worked. */
export function SetUpSecondFactor({ onDone }: { onDone: () => void }) {
  const t = useTranslations("account.second");
  const common = useTranslations("common");
  const queries = useQueryClient();
  const [setUp, setSetUp] = useState<{ totpURI: string; backupCodes: string[] }>();
  const [on, setOn] = useState(false);
  const [picture, setPicture] = useState("");
  useEffect(() => {
    if (setUp)
      void QRCode.toString(setUp.totpURI, { type: "svg", margin: 0 }).then((svg) =>
        setPicture(`data:image/svg+xml,${encodeURIComponent(svg)}`),
      );
  }, [setUp]);
  if (on && setUp) {
    return (
      <div className="grid gap-5">
        <h2 className="text-lg font-semibold">{t("codesTitle")}</h2>
        <Notice tone="warn">{t("codesText")}</Notice>
        <CopyBlock value={setUp.backupCodes.join("\n")} />
        <Button
          look="primary"
          onClick={async () => {
            await refresh(queries);
            onDone();
          }}
        >
          {t("codesSaved")}
        </Button>
      </div>
    );
  }
  if (!setUp) {
    return (
      <AuthForm
        title={t("title")}
        description={t("text")}
        action={common("next")}
        onSubmit={async ({ password = "" }) => {
          const result = await auth.twoFactor.enable({ password });
          if (result.error) return result;
          setSetUp(result.data as { totpURI: string; backupCodes: string[] });
        }}
      >
        <Field label={t("password")}>
          <Input name="password" type="password" required autoComplete="current-password" dir="ltr" autoFocus />
        </Field>
      </AuthForm>
    );
  }
  return (
    <AuthForm
      title={t("scan")}
      description={t("scanText")}
      action={t("turnOn")}
      onSubmit={async ({ code = "" }) => {
        const result = await auth.twoFactor.verifyTotp({ code: code.replaceAll(/\s/g, "") });
        if (result.error) return result;
        setOn(true);
      }}
    >
      {/* biome-ignore lint/performance/noImgElement: the picture is made here and never leaves the browser */}
      {picture && <img src={picture} alt={t("picture")} className="size-44 rounded-lg bg-white p-3" />}
      <p className="text-[13px] text-muted">
        {t("byHand")} <Code className="break-all">{new URL(setUp.totpURI).searchParams.get("secret")}</Code>
      </p>
      <Field label={t("code")}>
        <Input
          name="code"
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          dir="ltr"
          autoFocus
          className="font-mono text-base tracking-widest"
        />
      </Field>
    </AuthForm>
  );
}
