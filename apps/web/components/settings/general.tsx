"use client";
import { contract } from "@hirz/contracts";
import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Copy } from "@/components/ui/copy";
import { Confirm } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Code, Setting } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions, useAdvanced } from "@/lib/advanced";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { SubOrganizations } from "./sub-organizations";

export function GeneralSettings() {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const { organization, can } = useSession();
  const mine = can("organization.update");
  const update = useChange(contract.organizations.update, { onDone: () => say(common("saved")) });
  const [zone, setZone] = useState(organization.timeZone);
  const { settings } = organization;
  const save = common("save");
  const footer = mine && (
    <Button type="submit" look="primary" size="sm" busy={update.isPending}>
      {save}
    </Button>
  );
  const form = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
  };
  return (
    <>
      <form onSubmit={(event) => update.mutate({ body: { name: form(event).name!, timeZone: zone } })}>
        <Setting title={t("general")} footer={footer}>
          <fieldset disabled={!mine} className="grid gap-4 sm:grid-cols-2">
            <Field label={common("name")}>
              <Input name="name" defaultValue={organization.name} required maxLength={100} />
            </Field>
            <Field label={t("timeZone")} hint={t("timeZoneHint")}>
              <Select
                label={t("timeZone")}
                value={zone}
                onChange={setZone}
                disabled={!mine}
                options={[...new Set([zone, "UTC", ...Intl.supportedValuesOf("timeZone")])].map((value) => ({
                  value,
                  label: value,
                }))}
              />
            </Field>
          </fieldset>
          <Advanced>
            <p className="flex items-center gap-2 text-[13px] text-muted">
              {t("id")} <Code>{organization.id}</Code>
              <Copy value={organization.id} />
            </p>
          </Advanced>
        </Setting>
      </form>
      <Setting title={t("security")}>
        <Toggle
          label={t("secondFactor")}
          hint={t("secondFactorHint")}
          disabled={!mine || update.isPending}
          checked={!!settings.requireSecondFactor}
          onCheckedChange={(requireSecondFactor) => update.mutate({ body: { settings: { requireSecondFactor } } })}
        />
      </Setting>
      <Advanced used={!!settings.allowedNetworks?.length}>
        <form
          onSubmit={(event) =>
            update.mutate({
              body: {
                settings: {
                  allowedNetworks: form(event)
                    .networks!.split(/[\s,]+/)
                    .filter(Boolean),
                },
              },
            })
          }
        >
          <Setting title={t("networks")} description={t("networksText")} footer={footer}>
            <Field label={t("networksLabel")}>
              <Textarea
                name="networks"
                disabled={!mine}
                defaultValue={settings.allowedNetworks?.join("\n")}
                dir="ltr"
                placeholder={"203.0.113.0/24\n2001:db8::/32"}
                className="font-mono text-[13px]"
              />
            </Field>
          </Setting>
        </form>
      </Advanced>
      <form
        onSubmit={(event) => {
          const f = form(event);
          update.mutate({
            body: {
              settings: {
                auditRetentionDays: Number(f.days),
                sharing: {
                  maxDays: Number(f.maxDays),
                  external: settings.sharing?.external ?? true,
                },
              },
            },
          });
        }}
      >
        <Setting title={t("limits")} footer={footer}>
          <fieldset disabled={!mine} className="grid gap-4 sm:grid-cols-2">
            <Field label={t("audit")} hint={t("auditHint")}>
              <Input
                name="days"
                type="number"
                min={1}
                max={3650}
                defaultValue={settings.auditRetentionDays ?? 365}
                dir="ltr"
              />
            </Field>
            <Field label={t("sharing")}>
              <Input
                name="maxDays"
                type="number"
                min={1}
                max={365}
                defaultValue={settings.sharing?.maxDays ?? 30}
                dir="ltr"
              />
            </Field>
          </fieldset>
          <Toggle
            label={t("external")}
            hint={t("externalHint")}
            disabled={!mine || update.isPending}
            checked={settings.sharing?.external ?? true}
            onCheckedChange={(external) =>
              update.mutate({
                body: {
                  settings: { sharing: { maxDays: settings.sharing?.maxDays ?? 30, external } },
                },
              })
            }
          />
        </Setting>
      </form>
      {can("organization.create-sub") && <SubOrganizations />}
      {can("audit.read") && <Failed />}
      {can("organization.delete") && <Close />}
      <MoreOptions what={t("moreWhat")} />
    </>
  );
}

function Close() {
  const t = useTranslations("settings.close");
  const { organization } = useSession();
  const [asked, setAsked] = useState(false);
  const close = useChange(contract.organizations.close, { onDone: () => startAt("/welcome") });
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        <Button look="danger" size="sm" onClick={() => setAsked(true)}>
          {t("title")}
        </Button>
      }
    >
      {asked && (
        <Confirm
          open
          onClose={() => setAsked(false)}
          title={t("title")}
          description={t("sure")}
          action={t("title")}
          type={organization.name}
          busy={close.isPending}
          onConfirm={() => close.mutate({ body: { name: organization.name } })}
        />
      )}
    </Setting>
  );
}

function Failed() {
  const t = useTranslations("settings.failed");
  const common = useTranslations("common");
  const { ago } = useDates();
  const { can } = useSession();
  const { data } = useApi(contract.jobs.failed);
  const [advanced] = useAdvanced();
  const retry = useChange(contract.jobs.retry);
  if (!advanced && !data?.items.length) return null;
  return (
    <Setting title={t("title")} description={data?.items.length ? t("text") : t("none")}>
      {!!data?.items.length && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((job) => (
            <li key={job.id} className="flex items-center gap-3 px-3 py-2">
              <Code>{job.job}</Code>
              <span className="text-[13px] text-muted">{ago(job.failedAt)}</span>
              {can("audit.manage") && (
                <Button
                  size="sm"
                  className="ms-auto"
                  icon={<RotateCcw className="size-3.5" />}
                  onClick={() => retry.mutate({ job: job.id })}
                >
                  {common("tryAgain")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Setting>
  );
}
