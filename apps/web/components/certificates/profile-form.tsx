"use client";
import {
  type CertificateUsage,
  certificateKeyNames,
  certificateKeys,
  certificateUsages,
  contract,
} from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { type Step, Steps } from "@/components/access/steps";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { fieldProblem, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { type Authority, Choices, linesOf, type Profile } from "./parts";

/** What may be issued, for how long, by whom, and who has to say yes. */
export function ProfileForm({
  current,
  authorities,
  onClose,
}: {
  current?: Profile;
  authorities: Authority[];
  onClose: () => void;
}) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  // Those that sign certificates come first, a root only when there is nobody else.
  const usable = authorities.toSorted((a, b) => Number(a.kind === "root") - Number(b.kind === "root"));
  const [authority, setAuthority] = useState(current?.authority.id ?? usable[0]!.id);
  const [keyKinds, setKeyKinds] = useState(current?.keyKinds ?? [...certificateKeyNames]);
  const [usages, setUsages] = useState<CertificateUsage[]>(current?.usages ?? ["server", "client"]);
  const [wildcards, setWildcards] = useState(current?.wildcards ?? false);
  const [steps, setSteps] = useState<Step[]>(current?.steps ?? []);
  const onDone = () => {
    say(common("saved"));
    onClose();
  };
  const create = useChange(contract.certificateProfiles.create, { quiet: true, onDone });
  const update = useChange(contract.certificateProfiles.update, { quiet: true, onDone });
  const error = create.error ?? update.error;
  const problem = (name: string) => fieldProblem(error, name);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const days = Number(field("days"));
    const body = {
      ...{ name: field("name"), description: field("description"), authority },
      ...{ wildcards, usages, keyKinds, steps, days },
      permitted: linesOf(form.get("permitted")),
      excluded: form.has("excluded") ? linesOf(form.get("excluded")) : (current?.excluded ?? []),
      maxDays: Math.max(days, Number(field("maxDays")) || (current?.maxDays ?? 398)),
      renewDays: form.has("renewDays") ? Number(field("renewDays")) || null : current ? current.renewDays : 30,
    };
    const place = { project: project.slug };
    if (current) update.mutate({ ...place, profile: current.id, body });
    else create.mutate({ ...place, body });
  };
  return (
    <Dialog open wide onClose={onClose} title={current ? <bdi>{current.name}</bdi> : t("newRule")}>
      <form onSubmit={submit} className="grid gap-5">
        {!!error && !["permitted", "excluded", "days"].some(problem) && <Notice tone="bad">{text(error)}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={common("name")} hint={t("ruleNameHint")}>
            <Input
              name="name"
              required
              pattern="[a-z0-9][a-z0-9\-]*"
              maxLength={63}
              defaultValue={current?.name ?? ""}
              dir="ltr"
              spellCheck={false}
            />
          </Field>
          <Field label={t("whoSigns")}>
            <Select
              label={t("whoSigns")}
              value={authority}
              onChange={setAuthority}
              options={usable.map(({ id, name }) => ({ value: id, label: <bdi>{name}</bdi> }))}
            />
          </Field>
          <Field label={t("permitted")} hint={t("permittedHint")} error={problem("permitted")}>
            <Textarea
              name="permitted"
              rows={2}
              dir="ltr"
              spellCheck={false}
              placeholder="shop.internal"
              defaultValue={current?.permitted.join("\n") ?? ""}
            />
          </Field>
          <Field label={t("days")} error={problem("days")}>
            <Input name="days" type="number" min={1} max={3650} required defaultValue={current?.days ?? 90} dir="ltr" />
          </Field>
        </div>
        <Toggle
          label={t("asksFirst")}
          hint={t("asksFirstHint")}
          checked={steps.length > 0}
          onCheckedChange={(on) => setSteps(on ? [{ approvers: [], needed: 1 }] : [])}
        />
        {steps.length > 0 && <Steps steps={steps} onChange={setSteps} />}
        <Advanced>
          <Toggle label={t("wildcards")} hint={t("wildcardsHint")} checked={wildcards} onCheckedChange={setWildcards} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("excluded")} hint={t("excludedHint")} error={problem("excluded")}>
              <Textarea
                name="excluded"
                rows={2}
                dir="ltr"
                spellCheck={false}
                defaultValue={current?.excluded.join("\n") ?? ""}
              />
            </Field>
            <Field label={t("description")}>
              <Input name="description" maxLength={500} defaultValue={current?.description ?? ""} />
            </Field>
            <Field label={t("maxDays")}>
              <Input name="maxDays" type="number" min={1} max={3650} defaultValue={current?.maxDays ?? 398} dir="ltr" />
            </Field>
            <Field label={t("renewDays")} hint={t("renewDaysHint")}>
              <Input
                name="renewDays"
                type="number"
                min={0}
                max={365}
                defaultValue={current ? (current.renewDays ?? 0) : 30}
                dir="ltr"
              />
            </Field>
            <Choices
              legend={t("usedFor")}
              all={certificateUsages}
              value={usages}
              onChange={setUsages}
              label={(one) => t(`usages.${one}`)}
            />
            <Choices
              legend={t("keyKinds")}
              all={certificateKeyNames}
              value={keyKinds}
              onChange={setKeyKinds}
              label={(one) => <bdi>{certificateKeys[one]}</bdi>}
            />
          </div>
        </Advanced>
        <MoreOptions what={t("moreRule")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
