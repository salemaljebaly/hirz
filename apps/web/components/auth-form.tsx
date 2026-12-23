"use client";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { Button } from "./ui/button";
import { Notice } from "./ui/parts";

type Result =
  { error: { code?: string | undefined; message?: string | undefined; status: number } | null } | undefined | void;
const known = [
  "INVALID_EMAIL_OR_PASSWORD",
  "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
  "PASSWORD_TOO_SHORT",
  "INVALID_TOKEN",
  "INVALID_CODE",
  "INVALID_BACKUP_CODE",
  "too_many_requests",
  "INVITATION_NEEDED",
  "SETUP_CODE_NEEDED",
  "BLOCKED",
  "INVALID_PASSWORD",
  "EMAIL_NOT_VERIFIED",
  "MAIL_NOT_ENOUGH",
] as const;

/** One question at a time: a heading, the fields, one button, and one place for what went wrong. */
export function AuthForm({
  title,
  description,
  action,
  onSubmit,
  children,
  after,
  look = "primary",
  before,
}: {
  title: ReactNode;
  description?: ReactNode;
  action: string;
  onSubmit: (values: Record<string, string>) => Promise<Result>;
  children?: ReactNode;
  after?: ReactNode;
  look?: "primary" | "secondary";
  /** The code of something that went wrong before anything was typed. */
  before?: string | undefined;
}) {
  const t = useTranslations("auth.problems");
  const named = (code: string | undefined) => {
    const found = known.find((one) => one === code);
    return found ? t(found) : t("other");
  };
  const [problem, setProblem] = useState(before && named(before));
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setBusy(true);
    setProblem(undefined);
    try {
      const error = (await onSubmit(values))?.error;
      if (error) setProblem(named(error.status === 429 ? "too_many_requests" : error.code));
    } catch {
      setProblem(t("unreachable"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-5">
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-muted">{description}</p>}
      </header>
      <form onSubmit={submit} className="grid gap-4">
        {problem && <Notice tone="bad">{problem}</Notice>}
        {children}
        <Button type="submit" look={look} busy={busy} className="w-full">
          {action}
        </Button>
      </form>
      {after}
    </div>
  );
}
