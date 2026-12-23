"use client";
import { contract } from "@hirz/contracts";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange } from "@/lib/api";

const wishes = {
  read: ["secrets.list", "secrets.read"],
  write: ["secrets.list", "secrets.read", "secrets.write"],
  all: ["secrets.list", "secrets.read", "secrets.write", "secrets.delete"],
  sessions: ["sessions.start"],
} as const;
const spans = { hour: 1, workday: 8, day: 24, week: 168, month: 720 };

/** Asks for rights that end by themselves. */
export function AskForAccess({
  project: given,
  first,
  onClose,
}: {
  project?: string;
  /** What somebody came here for. */
  first?: { environment: string; path: string; wish: keyof typeof wishes };
  onClose: () => void;
}) {
  const t = useTranslations("requests");
  const common = useTranslations("common");
  const router = useRouter();
  const { data: projects } = useApi(contract.projects.list, {}, { enabled: !given });
  const [slug, setSlug] = useState(given ?? null);
  const { data: project } = useApi(contract.projects.get, { project: slug ?? "" }, { enabled: !!slug });
  const [environment, setEnvironment] = useState<string | null>(first?.environment ?? null);
  const [wish, setWish] = useState<keyof typeof wishes>(first?.wish ?? "read");
  const [span, setSpan] = useState<keyof typeof spans>("workday");
  const ask = useChange(contract.requests.ask, {
    onDone: (answer) => {
      onClose();
      router.push(`/requests/${answer.project.slug}/${answer.id}`);
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!slug || !environment) return;
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    ask.mutate({
      project: slug,
      body: {
        environment,
        path: form.path?.trim() || "/",
        actions: [...wishes[wish]],
        hours: spans[span],
        reason: form.reason!,
        ...(form.ticket?.trim() && { ticket: form.ticket.trim() }),
      },
    });
  };
  return (
    <Dialog open onClose={onClose} title={t("ask")} description={t("askText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!given && (
          <Field label={t("project")}>
            <Select
              label={t("project")}
              placeholder={t("choose")}
              value={slug}
              onChange={(next) => {
                setSlug(next);
                setEnvironment(null);
              }}
              options={(projects?.items ?? []).map((p) => ({ value: p.slug, label: p.name }))}
            />
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("environment")}>
            <Select
              label={t("environment")}
              placeholder={t("choose")}
              value={environment}
              onChange={setEnvironment}
              options={(project?.environments ?? []).map((e) => ({ value: e.slug, label: e.name }))}
            />
          </Field>
          <Field label={t("howLong")}>
            <Select
              label={t("howLong")}
              value={span}
              onChange={setSpan}
              options={(Object.keys(spans) as (keyof typeof spans)[]).map((s) => ({
                value: s,
                label: t(`spans.${s}`),
              }))}
            />
          </Field>
        </div>
        <Field label={t("wish")}>
          <Select
            label={t("wish")}
            value={wish}
            onChange={setWish}
            options={(Object.keys(wishes) as (keyof typeof wishes)[]).map((w) => ({
              value: w,
              label: t(`wishes.${w}`),
            }))}
          />
        </Field>
        <Field label={t("why")}>
          <Textarea name="reason" required minLength={3} maxLength={500} />
        </Field>
        <Advanced used={!!first && first.path !== "/"}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("folder")} hint={t("folderHint")}>
              <Input name="path" defaultValue={first?.path ?? "/"} dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <Field label={t("ticket")} hint={t("ticketHint")} optional={common("optional")}>
              <Input name="ticket" maxLength={60} dir="ltr" />
            </Field>
          </div>
        </Advanced>
        <MoreOptions what={t("moreAsk")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" disabled={!slug || !environment} busy={ask.isPending}>
            {t("send")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
