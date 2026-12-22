"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { type Principal, usePrincipals } from "@/components/people/principals";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Toggle } from "@/components/ui/field";
import { Badge, Code, Empty } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

type Policy = Answer<typeof contract.policies.list>["items"][number];
type Step = Policy["steps"][number];
type Auto = NonNullable<Policy["auto"]>;

/** Places where a change or an access needs somebody else's yes. */
export function Policies() {
  const t = useTranslations("policies");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const place = { project: project.slug };
  const { data, error, isPending, refetch } = useApi(contract.policies.list, place);
  const [open, setOpen] = useState<Policy | "new">();
  const [deleting, setDeleting] = useState<Policy>();
  const remove = useChange(contract.policies.delete, { onDone: () => setDeleting(undefined) });
  const manage = project.can("policies.manage");
  const add = manage && (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
      {t("new")}
    </Button>
  );
  const names = (slugs: string[]) =>
    slugs.map((slug) =>
      slug === "*" ? t("everywhere") : (project.environments.find((e) => e.slug === slug)?.name ?? slug),
    );
  return (
    <>
      {!!data?.items.length && add}
      <Table<Policy>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={
          <Empty icon={<ShieldCheck />} title={t("empty")} action={add}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <button
                type="button"
                className="text-start font-medium underline-offset-4 hover:underline"
                onClick={() => setOpen(row)}
              >
                {row.name}
              </button>
            ),
          },
          { key: "kind", title: t("kind"), cell: (row) => <Badge>{t(`kinds.${row.kind}`)}</Badge> },
          {
            key: "where",
            title: t("where"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <>
                {names(row.environments).join(", ")} {row.path !== "/**" && <Code>{row.path}</Code>}
              </>
            ),
          },
          {
            key: "steps",
            title: t("needs"),
            className: "whitespace-nowrap",
            cell: (row) => t("approvals", { count: row.steps.reduce((sum, step) => sum + step.needed, 0) }),
          },
          ...(manage
            ? [
                {
                  key: "actions",
                  title: <span className="sr-only">{common("more")}</span>,
                  end: true,
                  cell: (row: Policy) => (
                    <IconButton
                      label={t("delete", { name: row.name })}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => setDeleting(row)}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      {open && <PolicyDialog policy={open === "new" ? null : open} onClose={() => setOpen(undefined)} />}
      {deleting && (
        <Confirm
          open
          onClose={() => setDeleting(undefined)}
          title={t("delete", { name: deleting.name })}
          description={t("deleteText")}
          action={common("delete")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ ...place, policy: deleting.id })}
        />
      )}
    </>
  );
}

const autoKinds = ["none", "pagerduty", "jira", "servicenow", "webhook"] as const;

function PolicyDialog({ policy, onClose }: { policy: Policy | null; onClose: () => void }) {
  const t = useTranslations("policies");
  const common = useTranslations("common");
  const project = useProject();
  const manage = project.can("policies.manage");
  const choices = usePrincipals(["user", "group"]);
  const last = project.environments.at(-1)?.slug;
  const [kind, setKind] = useState<Policy["kind"]>(policy?.kind ?? "change");
  const [environments, setEnvironments] = useState(policy?.environments ?? (last ? [last] : []));
  const [steps, setSteps] = useState<Step[]>(policy?.steps ?? [{ approvers: [], needed: 1 }]);
  const [breakGlass, setBreakGlass] = useState(policy?.breakGlass ?? false);
  const [auto, setAuto] = useState<(typeof autoKinds)[number]>(policy?.auto?.kind ?? "none");
  const create = useChange(contract.policies.create, { onDone: onClose });
  const update = useChange(contract.policies.update, { onDone: onClose });
  const set = (index: number, next: Partial<Step>) =>
    setSteps(steps.map((step, i) => (i === index ? { ...step, ...next } : step)));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const rule = {
      none: null,
      pagerduty: { kind: "pagerduty", schedule: form.schedule ?? "" },
      jira: {
        kind: "jira",
        site: form.site ?? "",
        statuses: (form.statuses ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      },
      servicenow: { kind: "servicenow", site: form.site ?? "" },
      webhook: { kind: "webhook", url: form.site ?? "" },
    }[auto] as Auto | null;
    const body = {
      name: form.name!,
      environments,
      path: form.path?.trim() || policy?.path || "/**",
      steps,
      breakGlass,
      maxHours: form.maxHours === undefined ? (policy?.maxHours ?? null) : Number(form.maxHours) || null,
      auto: rule,
      ...(form.autoToken && { autoToken: form.autoToken }),
    };
    if (policy) update.mutate({ project: project.slug, policy: policy.id, body });
    else create.mutate({ project: project.slug, body: { kind, ...body } });
  };
  const everywhere = environments.includes("*");
  return (
    <Dialog open wide onClose={onClose} title={policy?.name ?? t("new")} description={t("text")}>
      <form onSubmit={submit} className="grid gap-5">
        <fieldset disabled={!manage} className="contents">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={common("name")}>
              <Input name="name" defaultValue={policy?.name ?? t("usualName")} required maxLength={100} />
            </Field>
            <Field label={t("kind")} hint={t(`kindHints.${kind}`)}>
              <Select
                label={t("kind")}
                value={kind}
                onChange={setKind}
                disabled={!!policy}
                options={(["change", "access"] as const).map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
              />
            </Field>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-[13px] font-medium">{t("where")}</legend>
            <Checkbox
              label={t("everywhere")}
              checked={everywhere}
              onCheckedChange={(on) => setEnvironments(on ? ["*"] : [])}
            />
            {!everywhere &&
              project.environments.map((e) => (
                <Checkbox
                  key={e.id}
                  label={e.name}
                  checked={environments.includes(e.slug)}
                  onCheckedChange={(on) =>
                    setEnvironments(on ? [...environments, e.slug] : environments.filter((slug) => slug !== e.slug))
                  }
                />
              ))}
          </fieldset>
          <div className="grid gap-3">
            {steps.map((step, index) => (
              <StepFields
                // biome-ignore lint/suspicious/noArrayIndexKey: a step is its place in the order
                key={index}
                number={index + 1}
                step={step}
                choices={choices}
                onChange={(next) => set(index, next)}
                {...(steps.length > 1 && { onRemove: () => setSteps(steps.filter((_, i) => i !== index)) })}
              />
            ))}
            <Advanced used={steps.length > 1}>
              <Button
                size="sm"
                className="justify-self-start"
                icon={<Plus className="size-4" />}
                onClick={() => setSteps([...steps, { approvers: [], needed: 1 }])}
              >
                {t("addStep")}
              </Button>
            </Advanced>
          </div>
          <Toggle label={t("glass")} hint={t("glassHint")} checked={breakGlass} onCheckedChange={setBreakGlass} />
          <Advanced used={!!policy?.auto || !!policy?.maxHours || (!!policy && policy.path !== "/**")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("path")} hint={t("pathHint")}>
                <Input name="path" defaultValue={policy?.path ?? "/**"} dir="ltr" className="font-mono text-[13px]" />
              </Field>
              {kind === "access" && (
                <Field label={t("maxHours")} optional={common("optional")}>
                  <Input
                    name="maxHours"
                    type="number"
                    min={1}
                    max={8760}
                    defaultValue={policy?.maxHours ?? ""}
                    dir="ltr"
                  />
                </Field>
              )}
            </div>
            <Field label={t("auto")} hint={t("autoHint")}>
              <Select
                label={t("auto")}
                value={auto}
                onChange={setAuto}
                options={autoKinds.map((k) => ({ value: k, label: t(`autoKinds.${k}`) }))}
              />
            </Field>
            {auto !== "none" && (
              <div className="grid gap-4 sm:grid-cols-2">
                {auto === "pagerduty" ? (
                  <Field label={t("schedule")}>
                    <Input
                      name="schedule"
                      required
                      dir="ltr"
                      defaultValue={policy?.auto?.kind === "pagerduty" ? policy.auto.schedule : ""}
                    />
                  </Field>
                ) : (
                  <Field label={t("site")}>
                    <Input
                      name="site"
                      type="url"
                      required
                      dir="ltr"
                      placeholder="https://"
                      defaultValue={
                        policy?.auto && "site" in policy.auto
                          ? policy.auto.site
                          : policy?.auto && "url" in policy.auto
                            ? policy.auto.url
                            : ""
                      }
                    />
                  </Field>
                )}
                {auto === "jira" && (
                  <Field label={t("statuses")} hint={t("statusesHint")}>
                    <Input
                      name="statuses"
                      required
                      defaultValue={policy?.auto?.kind === "jira" ? policy.auto.statuses.join(", ") : ""}
                    />
                  </Field>
                )}
                <Field label={t("autoToken")} hint={t(`tokenHints.${auto}`)}>
                  <Input name="autoToken" type="password" autoComplete="new-password" dir="ltr" />
                </Field>
              </div>
            )}
          </Advanced>
        </fieldset>
        <MoreOptions what={t("moreWhat")} />
        <DialogActions onCancel={onClose}>
          {manage && (
            <Button
              type="submit"
              look="primary"
              disabled={!environments.length}
              busy={create.isPending || update.isPending}
            >
              {common("save")}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}

function StepFields({
  number,
  step,
  choices,
  onChange,
  onRemove,
}: {
  number: number;
  step: Step;
  choices: ReturnType<typeof usePrincipals>;
  onChange: (next: Partial<Step>) => void;
  onRemove?: () => void;
}) {
  const t = useTranslations("policies");
  const has = (p: Principal) => step.approvers.some((a) => a.kind === p.kind && a.id === p.id);
  const free = choices.filter((c) => !has(c));
  return (
    <fieldset className="grid gap-3 rounded-lg border border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{t("step", { number })}</span>
        {onRemove && (
          <IconButton label={t("removeStep", { number })} icon={<Trash2 className="size-4" />} onClick={onRemove} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {step.approvers.map((a) => (
          <button
            key={`${a.kind}/${a.id}`}
            type="button"
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-sunken px-2 text-[13px] hover:bg-hover"
            aria-label={t("removeApprover", { name: choices.find((c) => c.id === a.id)?.name ?? a.id })}
            onClick={() => onChange({ approvers: step.approvers.filter((other) => other !== a) })}
          >
            {choices.find((c) => c.kind === a.kind && c.id === a.id)?.name ?? a.id} ×
          </button>
        ))}
        {!step.approvers.length && <span className="text-[13px] text-muted">{t("administrators")}</span>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("addApprover")}>
          <Select
            label={t("addApprover")}
            placeholder={t("choose")}
            value={null}
            onChange={(key: string) => {
              const [kind = "user", id = ""] = key.split("/");
              onChange({ approvers: [...step.approvers, { kind: kind as "user" | "group", id }] });
            }}
            options={free.map((c) => ({ value: `${c.kind}/${c.id}`, label: c.name, hint: c.hint }))}
          />
        </Field>
        <Field label={t("needed")}>
          <Input
            type="number"
            min={1}
            max={20}
            value={step.needed}
            onValueChange={(value) => onChange({ needed: Math.max(1, Number(value) || 1) })}
            dir="ltr"
          />
        </Field>
      </div>
    </fieldset>
  );
}
