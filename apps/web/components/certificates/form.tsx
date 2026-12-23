"use client";
import { certificateKeys, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { fieldProblem, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { Choices, linesOf, type Profile } from "./parts";

export function NewCertificate({
  profiles,
  onClose,
  onMade,
}: {
  profiles: Profile[];
  onClose: () => void;
  onMade: (id: string) => void;
}) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [profile, setProfile] = useState(profiles[0]!);
  const [keyKind, setKeyKind] = useState(profile.keyKinds[0]!);
  const [usages, setUsages] = useState(profile.usages);
  const [renews, setRenews] = useState(true);
  const [brings, setBrings] = useState(false);
  const create = useChange(contract.certificates.create, {
    quiet: true,
    onDone: ({ certificate }) => {
      say(t(!certificate ? "asked" : certificate.state === "ordering" ? "ordered" : "made"));
      if (certificate) onMade(certificate.id);
      else onClose();
    },
  });
  const choose = (id: string) => {
    const next = profiles.find((one) => one.id === id)!;
    setProfile(next);
    setKeyKind(next.keyKinds[0]!);
    setUsages(next.usages);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    create.mutate({
      project: project.slug,
      body: {
        names: linesOf(form.get("names")),
        profile: profile.id,
        ...(field("commonName") && { commonName: field("commonName") }),
        ...(field("days") && { days: Number(field("days")) }),
        ...(field("reason") && { reason: field("reason") }),
        ...(usages.length !== profile.usages.length && { usages }),
        ...(brings ? { request: field("request") } : { keyKind, ...(!renews && { renewDays: null }) }),
      },
    });
  };
  const { error } = create;
  const problem = (field: string) => fieldProblem(error, field);
  const shownAtField = ["names", "days", "request", "commonName"].some(problem);
  return (
    <Dialog open onClose={onClose} title={t("new")} description={t("newText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!error && !shownAtField && <Notice tone="bad">{text(error)}</Notice>}
        <Field
          label={t("names")}
          hint={t(profile.permitted.length ? "namesHintLimited" : "namesHint", {
            names: profile.permitted.slice(0, 3).join(", "),
          })}
          error={problem("names")}
          {...(brings && { optional: common("optional") })}
        >
          <Textarea
            name="names"
            required={!brings}
            rows={2}
            dir="ltr"
            spellCheck={false}
            placeholder={profile.permitted[0] ? `api.${profile.permitted[0]}` : "api.shop.internal"}
          />
        </Field>
        {profiles.length > 1 && (
          <Field label={t("rule")} hint={profile.description}>
            <Select
              label={t("rule")}
              value={profile.id}
              onChange={choose}
              options={profiles.map(({ id, name }) => ({ value: id, label: <bdi>{name}</bdi> }))}
            />
          </Field>
        )}
        {profile.steps.length > 0 && (
          <Field label={t("reason")} hint={t("reasonHint")}>
            <Input name="reason" maxLength={500} />
          </Field>
        )}
        <Advanced>
          <Toggle
            label={t("bringsRequest")}
            hint={t("bringsRequestHint")}
            checked={brings}
            onCheckedChange={setBrings}
          />
          {brings ? (
            <Field label={t("request")} error={problem("request")}>
              <Textarea
                name="request"
                required
                rows={5}
                dir="ltr"
                spellCheck={false}
                autoComplete="off"
                placeholder="-----BEGIN CERTIFICATE REQUEST-----"
              />
            </Field>
          ) : (
            <>
              <Toggle
                label={t("renews")}
                hint={t("renewsHint", { days: profile.renewDays ?? 0 })}
                checked={renews && !!profile.renewDays}
                disabled={!profile.renewDays}
                onCheckedChange={setRenews}
              />
              <Field label={t("keyKind")}>
                <Select
                  label={t("keyKind")}
                  value={keyKind}
                  onChange={setKeyKind}
                  options={profile.keyKinds.map((value) => ({ value, label: <bdi>{certificateKeys[value]}</bdi> }))}
                />
              </Field>
            </>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("days")} hint={t("daysHint", { days: profile.maxDays })} error={problem("days")}>
              <Input
                name="days"
                type="number"
                min={1}
                max={profile.maxDays}
                placeholder={`${profile.days}`}
                dir="ltr"
              />
            </Field>
            <Field label={t("commonName")} optional={common("optional")} error={problem("commonName")}>
              <Input name="commonName" maxLength={64} />
            </Field>
          </div>
          <Choices
            legend={t("usedFor")}
            all={profile.usages}
            value={usages}
            onChange={setUsages}
            label={(one) => t(`usages.${one}`)}
          />
        </Advanced>
        <MoreOptions what={t("moreOptions")} />
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {t(profile.steps.length ? "ask" : "make")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** One from another place, so it stands in the list and nobody forgets when it ends. */
export function BringCertificate({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const bring = useChange(contract.certificates.import, { quiet: true, onDone: ({ id }) => onMade(id) });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const key = String(form.get("key")).trim();
    bring.mutate({
      project: project.slug,
      body: { certificate: String(form.get("certificate")), ...(key && { key }) },
    });
  };
  const problem = (field: string) => fieldProblem(bring.error, field);
  return (
    <Dialog open onClose={onClose} title={t("bring")} description={t("bringText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!bring.error && !problem("certificate") && !problem("key") && <Notice tone="bad">{text(bring.error)}</Notice>}
        <Field label={t("certificate")} hint={t("bringHint")} error={problem("certificate")}>
          <Textarea
            name="certificate"
            required
            rows={5}
            dir="ltr"
            spellCheck={false}
            placeholder="-----BEGIN CERTIFICATE-----"
          />
        </Field>
        <Field label={t("privateKey")} optional={common("optional")} hint={t("bringKeyHint")} error={problem("key")}>
          <Textarea name="key" rows={3} dir="ltr" spellCheck={false} autoComplete="off" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={bring.isPending}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
