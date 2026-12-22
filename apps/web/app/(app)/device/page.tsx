"use client";
import { contract } from "@hirz/contracts";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Code, Notice } from "@/components/ui/parts";
import { useApi, useChange } from "@/lib/api";

function Device() {
  const t = useTranslations("device");
  const [code, setCode] = useState(useSearchParams().get("code") ?? "");
  const { data, error } = useApi(contract.devices.find, { code }, { enabled: !!code });
  const approve = useChange(contract.devices.approve);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCode(String(new FormData(event.currentTarget).get("code")).trim().toUpperCase());
  };
  return (
    <div className="mx-auto grid w-full max-w-md gap-5 py-8">
      <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
      {approve.isSuccess ? (
        <Notice tone="good">{t("done")}</Notice>
      ) : data && code ? (
        <>
          <Code className="justify-self-start rounded-lg border border-line bg-surface px-4 py-2 text-2xl tracking-widest">
            {code}
          </Code>
          <p className="break-words">{t("found", { name: data.name, address: data.address })}</p>
          <Notice tone="warn">{t("warn")}</Notice>
          <Button look="primary" busy={approve.isPending} onClick={() => approve.mutate({ device: data.id, body: {} })}>
            {t("approve")}
          </Button>
        </>
      ) : (
        <form onSubmit={submit} className="grid gap-4">
          <p className="text-muted">{t("text")}</p>
          <Field label={t("code")} error={error ? t("missing") : undefined}>
            <Input
              name="code"
              required
              dir="ltr"
              autoFocus
              autoComplete="off"
              placeholder="BCDF-GHJK"
              className="font-mono text-base tracking-widest uppercase"
            />
          </Field>
          <Button type="submit" look="primary">
            {t("find")}
          </Button>
        </form>
      )}
    </div>
  );
}
export default function DevicePage() {
  return (
    <Suspense>
      <Device />
    </Suspense>
  );
}
