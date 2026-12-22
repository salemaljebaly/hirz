"use client";
import { type CallArguments, contract } from "@hirz/contracts";
import { AppWindow, Check } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, Notice, Skeleton } from "@/components/ui/parts";
import { useApi, useChange } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useActionName } from "@/lib/words";

type Request = NonNullable<CallArguments<typeof contract.oauthApps.look>[0]>["query"];

/** Where the browser goes when the answer is no. Only for an address the server has already accepted. */
export function refusal({ redirect_uri, state }: { redirect_uri: string; state?: string | undefined }) {
  const back = new URL(redirect_uri);
  back.searchParams.set("error", "access_denied");
  if (state) back.searchParams.set("state", state);
  return back;
}

/** A program of the organisation asks to act for the person. */
export function AllowProgram() {
  const t = useTranslations("agents");
  const actionName = useActionName();
  const { organization } = useSession();
  const request = Object.fromEntries(useSearchParams()) as Request;
  const [refused, setRefused] = useState(false);
  const { data, error } = useApi(contract.oauthApps.look, { query: request });
  const approve = useChange(contract.oauthApps.approve, { onDone: ({ redirect }) => location.assign(redirect) });
  if (error) return <Notice tone="bad">{t("wrong")}</Notice>;
  if (!data) return <Skeleton className="h-80" />;
  if (approve.isSuccess || refused) return <Notice tone="good">{t("sent")}</Notice>;
  const { client_id, redirect_uri, scope, code_challenge, state } = request;
  return (
    <Card>
      <div className="grid gap-5 p-6">
        <div className="grid size-10 place-items-center rounded-full bg-sunken text-muted">
          <AppWindow className="size-5" aria-hidden />
        </div>
        <header className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight break-words">{t("askProgram", { name: data.name })}</h1>
          <p className="text-muted">{t("askProgramText", { organization: organization.name })}</p>
        </header>
        <ul className="grid gap-2">
          {data.scopes.map((scope) => (
            <li key={scope.action} className="flex items-start gap-2">
              <Check className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
              {actionName(scope.action)}
            </li>
          ))}
        </ul>
        <Notice tone="info">{t("returnsTo", { address: data.returnsTo })}</Notice>
        <div className="flex justify-end gap-2">
          <Button
            onClick={() => {
              setRefused(true);
              location.assign(refusal(request));
            }}
          >
            {t("refuse")}
          </Button>
          <Button
            look="primary"
            busy={approve.isPending}
            onClick={() =>
              approve.mutate({
                body: { client_id, redirect_uri, code_challenge, ...(scope && { scope }), ...(state && { state }) },
              })
            }
          >
            {t("allow")}
          </Button>
        </div>
      </div>
    </Card>
  );
}
