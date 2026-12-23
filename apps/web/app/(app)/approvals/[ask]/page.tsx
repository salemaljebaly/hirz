"use client";
import { type Answer, contract } from "@hirz/contracts";
import { ArrowLeft, Check, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AskState } from "@/components/agent-work/asks";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Card, Code, Empty, Notice, Page, Skeleton } from "@/components/ui/parts";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";

type Ask = Answer<typeof contract.agentAsks.get>;

/** One request of an agent, exactly as it will be sent. Notices lead here, so it has to work on a phone. */
export default function ApprovalPage() {
  const { ask } = useParams<{ ask: string }>();
  const text = useErrorText();
  const { data, error } = useApi(
    contract.agentAsks.get,
    { ask },
    { refetchInterval: (now) => (now?.state === "open" ? 5000 : false) },
  );
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64" />;
  return <View ask={data} />;
}

function View({ ask }: { ask: Ask }) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const { ago } = useDates();
  const [note, setNote] = useState("");
  const decide = useChange(contract.agentAsks.decide);
  const { session, request } = ask;
  const say = (decision: "approve" | "refuse") => decide.mutate({ ask: ask.id, body: { decision, note } });
  const deciding = ask.state === "open" && ask.mayDecide;
  return (
    <div className="mx-auto w-full max-w-2xl">
      <Page
        title={
          <span className="flex flex-wrap items-center gap-2">
            <Link href="/agents?view=asks" aria-label={common("back")} className="text-muted hover:text-ink">
              <ArrowLeft className="flip size-5" aria-hidden />
            </Link>
            {t("wants", { name: session.name })}
            <AskState state={ask.state} />
          </span>
        }
        description={
          <>
            {t("ofIn", { holder: session.holder, project: ask.project.name })}
            {ask.state === "open" && ` · ${t("closes", { when: ago(ask.expiresAt) })}`}
          </>
        }
      >
        {session.task && (
          <Notice>
            <span className="font-medium">{t("taskIs")}</span> <bdi>{session.task}</bdi>
          </Notice>
        )}
        <Card>
          <div className="grid gap-1 border-b border-line p-4">
            <span className="text-[13px] text-muted">
              {t("through")} <bdi>{ask.service}</bdi>
            </span>
            <Code className="text-sm break-all">
              <span className="font-semibold">{request.method}</span> {request.url}
            </Code>
          </div>
          {request.headers.length > 0 && (
            <details className="border-b border-line px-4 py-3">
              <summary className="cursor-pointer text-[13px] text-muted">
                {t("headers", { count: request.headers.length })}
              </summary>
              <dl className="mt-2 grid gap-1">
                {request.headers.map(([name, value], index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a header may come twice, and the list does not change
                  <div key={index} dir="ltr" className="font-mono text-[13px] break-all">
                    <dt className="inline text-muted">{name}: </dt>
                    <dd className="inline">{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          <div className="p-4">
            {request.body ? (
              <>
                {!request.bodyIsText && <p className="mb-2 text-[13px] text-muted">{t("notText")}</p>}
                <pre dir="ltr" className="font-mono text-[13px] break-all whitespace-pre-wrap">
                  {request.body}
                </pre>
              </>
            ) : (
              <p className="text-[13px] text-muted">{t("noBody")}</p>
            )}
          </div>
        </Card>
        {deciding ? (
          <div className="sticky bottom-0 -mx-1 grid gap-3 border-t border-line bg-page px-1 pt-3 pb-4">
            <p className="text-[13px] text-muted">{t("onceText")}</p>
            <Field label={t("note")} optional={common("optional")}>
              <Input value={note} onValueChange={(next) => setNote(String(next))} maxLength={500} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Button
                className="h-11"
                icon={<X className="size-4" />}
                disabled={decide.isPending}
                onClick={() => say("refuse")}
              >
                {t("refuse")}
              </Button>
              <Button
                look="primary"
                className="h-11"
                icon={<Check className="size-4" />}
                busy={decide.isPending}
                onClick={() => say("approve")}
              >
                {t("approve")}
              </Button>
            </div>
          </div>
        ) : (
          <Notice tone={ask.state === "refused" ? "bad" : ask.state === "open" ? "info" : "good"}>
            {ask.state === "open"
              ? t("notYours")
              : ask.decidedBy
                ? t(ask.state === "refused" ? "refusedBy" : "approvedBy", { name: ask.decidedBy })
                : t("nobodyDecided")}
            {ask.note && (
              <>
                {" "}
                <bdi>«{ask.note}»</bdi>
              </>
            )}
          </Notice>
        )}
      </Page>
    </div>
  );
}
