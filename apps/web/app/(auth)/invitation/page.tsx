"use client";
import { ApiError, contract } from "@hirz/contracts";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Splash } from "@/components/shell/splash";
import { Button, buttonStyle } from "@/components/ui/button";
import { Notice } from "@/components/ui/parts";
import { invitationKey, startAt } from "@/lib/after-sign-in";
import { useApi, useChange, useErrorText } from "@/lib/api";

export default function InvitationPage() {
  const t = useTranslations("auth.invitation");
  const text = useErrorText();
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    if (location.hash.length > 1) {
      sessionStorage.setItem(invitationKey, location.hash.slice(1));
      history.replaceState(null, "", location.pathname);
    }
    setToken(sessionStorage.getItem(invitationKey));
  }, []);
  const { error, isPending } = useApi(contract.organizations.session);
  const accept = useChange(contract.organizations.acceptInvitation, {
    quiet: true,
    onDone: () => {
      sessionStorage.removeItem(invitationKey);
      startAt("/");
    },
  });
  if (token === undefined || isPending) return <Splash />;
  if (!token) return <Notice tone="bad">{t("missing")}</Notice>;
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <div className="grid gap-5">
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-muted">{signedOut ? t("signedOut") : t("signedIn")}</p>
      </header>
      {accept.error ? <Notice tone="bad">{text(accept.error)}</Notice> : null}
      {signedOut ? (
        <div className="grid gap-2">
          <Link href="/sign-up" className={buttonStyle("primary")}>
            {t("signUp")}
          </Link>
          <Link href="/sign-in" className={buttonStyle()}>
            {t("signIn")}
          </Link>
        </div>
      ) : (
        <Button look="primary" busy={accept.isPending} onClick={() => accept.mutate({ body: { token } })}>
          {t("accept")}
        </Button>
      )}
    </div>
  );
}
