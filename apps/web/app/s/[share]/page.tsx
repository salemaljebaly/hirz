"use client";
import { contract } from "@hirz/contracts";
import { LockKeyhole } from "lucide-react";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { AuthFooter } from "@/components/auth-footer";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Mark } from "@/components/ui/mark";
import { Notice, Skeleton } from "@/components/ui/parts";
import { call, useApi, useErrorText } from "@/lib/api";
import { openFromLink, sealForLink } from "@/lib/seal";

export default function SharedPage() {
  const t = useTranslations("shared");
  const text = useErrorText();
  const { share } = useParams<{ share: string }>();
  const [key, setKey] = useState("");
  useEffect(() => setKey(location.hash.slice(1)), []);
  const { data, error } = useApi(contract.shares.peek, { share });
  const [content, setContent] = useState<string>();
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const password = f.password ? { password: f.password } : {};
    setBusy(true);
    setProblem(undefined);
    try {
      if (data?.kind === "request") {
        await call(contract.shares.fill, {
          share,
          body: { ...password, content: await sealForLink(f.content!, key) },
        });
        setSent(true);
      } else {
        const answer = await call(contract.shares.open, { share, body: password });
        setContent(
          await openFromLink(answer.content, key).catch(() => {
            throw new Error("key");
          }),
        );
      }
    } catch (failure) {
      setProblem(failure instanceof Error && failure.message === "key" ? t("wrongKey") : text(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid min-h-dvh grid-rows-[1fr_auto] justify-items-center px-4">
      <main className="grid w-full max-w-md content-center gap-6 py-10">
        <Mark className="size-8" />
        {error ? (
          <>
            <h1 className="text-xl font-semibold">{t("goneTitle")}</h1>
            <p className="text-muted">{t("goneText")}</p>
          </>
        ) : !data ? (
          <Skeleton className="h-40" />
        ) : sent ? (
          <Notice tone="good">{t("sent")}</Notice>
        ) : (
          <>
            <header className="grid gap-1">
              <h1 className="text-xl font-semibold tracking-tight">
                {data.title || (data.kind === "send" ? t("sendTitle") : t("requestTitle"))}
              </h1>
              <p className="text-muted">{data.kind === "send" ? t("sendText") : t("requestText")}</p>
            </header>
            {content !== undefined ? (
              <CopyBlock value={content} />
            ) : !key ? (
              <Notice tone="bad">{t("noKey")}</Notice>
            ) : (
              <form onSubmit={submit} className="grid gap-4">
                {problem && <Notice tone="bad">{problem}</Notice>}
                {data.kind === "request" && (
                  <Field label={t("content")}>
                    <Textarea
                      name="content"
                      required
                      dir="ltr"
                      spellCheck={false}
                      className="min-h-28 font-mono text-[13px]"
                    />
                  </Field>
                )}
                {data.hasPassword && (
                  <Field label={t("password")}>
                    <Input name="password" type="password" required autoComplete="off" dir="ltr" />
                  </Field>
                )}
                <Button type="submit" look="primary" busy={busy} icon={<LockKeyhole className="size-4" />}>
                  {data.kind === "send" ? t("open") : t("send")}
                </Button>
              </form>
            )}
          </>
        )}
      </main>
      <AuthFooter />
    </div>
  );
}
