"use client";
import { type Answer, ApiError, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { startAt } from "@/lib/after-sign-in";
import { call } from "@/lib/api";

type Ways = Answer<typeof contract.signIn.find>;
/** What the form shows for a problem that one of our own routes answers with. */
export const asProblem = (error: unknown) => {
  if (!(error instanceof ApiError)) throw error;
  return { error: { code: error.code, status: error.status } };
};

/** The address of a person says which organisation is meant, and that says how they sign in. */
export function Organization({
  email,
  next,
  onBack,
  onRecover,
}: {
  email: string;
  next: string;
  onBack: () => void;
  onRecover: (email: string) => void;
}) {
  const t = useTranslations("auth.organization");
  const common = useTranslations("common");
  const words = useTranslations("auth");
  const [found, setFound] = useState<Ways & { email: string }>();
  const start = (id: string) => startAt(`/sso/${id}/start?next=${encodeURIComponent(next)}`);
  return (
    <AuthForm
      title={t("title")}
      description={t("text")}
      action={t("action")}
      onSubmit={async ({ email = "" }) => {
        try {
          const ways = await call(contract.signIn.find, { body: { email } });
          if (ways.connections.length === 1 && !ways.enforced) start(ways.connections[0]!.id);
          else setFound({ ...ways, email });
        } catch (error) {
          return asProblem(error);
        }
      }}
      after={
        <div className="grid gap-3">
          {found && !found.connections.length && <Notice tone="warn">{t("none")}</Notice>}
          {found?.connections.map((connection) => (
            <Button key={connection.id} look="primary" onClick={() => start(connection.id)}>
              {words("signIn.with", { provider: connection.name })}
            </Button>
          ))}
          {found?.enforced && (
            <Button look="ghost" onClick={() => onRecover(found.email)}>
              {t("recover")}
            </Button>
          )}
          <Button look="ghost" onClick={onBack}>
            {common("back")}
          </Button>
        </div>
      }
    >
      <Field label={words("email")}>
        <Input name="email" type="email" autoComplete="username" defaultValue={email} required dir="ltr" autoFocus />
      </Field>
    </AuthForm>
  );
}

/** For an owner when the provider does not work: a code opens the password for a quarter of an hour. */
export function Recovery({
  email,
  onBack,
  onDone,
}: {
  email: string;
  onBack: () => void;
  onDone: (email: string) => void;
}) {
  const t = useTranslations("auth.organization");
  const common = useTranslations("common");
  const words = useTranslations("auth");
  return (
    <AuthForm
      title={t("recover")}
      description={t("recoverText")}
      action={t("recoverAction")}
      onSubmit={async ({ email = "", code = "" }) => {
        try {
          await call(contract.signIn.recover, { body: { email, code } });
          onDone(email);
        } catch (error) {
          return asProblem(error);
        }
      }}
      after={
        <Button look="ghost" onClick={onBack}>
          {common("back")}
        </Button>
      }
    >
      <Field label={words("email")}>
        <Input name="email" type="email" defaultValue={email} required dir="ltr" />
      </Field>
      <Field label={t("code")}>
        <Input name="code" required dir="ltr" autoComplete="off" className="font-mono" autoFocus />
      </Field>
    </AuthForm>
  );
}
