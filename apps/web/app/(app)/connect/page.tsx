"use client";
import { type CallArguments, contract } from "@hirz/contracts";
import { Bot } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { RightsFields, usualRights } from "@/components/agents/rights";
import { Button } from "@/components/ui/button";
import { Card, Notice, Skeleton } from "@/components/ui/parts";
import { useApi, useChange } from "@/lib/api";
import { useSession } from "@/lib/session";

type Request = NonNullable<CallArguments<typeof contract.agents.look>[0]>["query"];

/** An agent's program sends the browser here. Nothing happens until the person says yes. */
function Connect() {
  const t = useTranslations("agents");
  const { organization } = useSession();
  const request = Object.fromEntries(useSearchParams()) as Request;
  const [rights, setRights] = useState(usualRights);
  const [refused, setRefused] = useState(false);
  const { data, error } = useApi(contract.agents.look, { query: request });
  const approve = useChange(contract.agents.approve, {
    onDone: ({ redirect }) => location.assign(redirect),
  });
  const refuse = () => {
    setRefused(true);
    const back = new URL(request.redirect_uri);
    back.searchParams.set("error", "access_denied");
    if (request.state) back.searchParams.set("state", request.state);
    location.assign(back);
  };
  if (error) return <Notice tone="bad">{t("wrong")}</Notice>;
  if (!data) return <Skeleton className="h-80" />;
  if (approve.isSuccess || refused) return <Notice tone="good">{t("sent")}</Notice>;
  return (
    <Card>
      <div className="grid gap-5 p-6">
        <div className="grid size-10 place-items-center rounded-full bg-sunken text-muted">
          <Bot className="size-5" aria-hidden />
        </div>
        <header className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight break-words">{t("ask", { name: data.name })}</h1>
          <p className="text-muted">{t("askText", { organization: organization.name })}</p>
        </header>
        <Notice tone={data.local ? "info" : "warn"}>
          {data.local ? t("returnsHere") : t("returnsTo", { address: data.returnsTo })}
        </Notice>
        <RightsFields value={rights} onChange={setRights} />
        <div className="flex justify-end gap-2">
          <Button onClick={refuse}>{t("refuse")}</Button>
          <Button
            look="primary"
            busy={approve.isPending}
            onClick={() => approve.mutate({ body: { request, ...rights } })}
          >
            {t("allow")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
export default function ConnectPage() {
  return (
    <div className="mx-auto w-full max-w-lg py-6">
      <Suspense>
        <Connect />
      </Suspense>
    </div>
  );
}
