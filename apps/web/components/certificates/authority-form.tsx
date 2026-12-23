"use client";
import { type CertificateKey, certificateKeyNames, certificateKeys, contract } from "@hirz/contracts";
import { Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { saveFile } from "@/lib/save-file";
import { type Authority, fileOf, linesOf } from "./parts";

const kinds = ["intermediate", "root", "outside"] as const;
const about = ["organization", "unit", "locality", "state", "country"] as const;

export function NewAuthority({ authorities, onClose }: { authorities: Authority[]; onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const parents = authorities.filter(({ state, pathLength }) => state === "on" && pathLength !== 0);
  const [kind, setKind] = useState<(typeof kinds)[number]>(parents.length ? "intermediate" : "root");
  const [parent, setParent] = useState(parents[0]?.id ?? "");
  const [keyKind, setKeyKind] = useState<CertificateKey>("ecdsa-p384");
  const create = useChange(contract.authorities.create, {
    quiet: true,
    onDone: ({ name }) => {
      say(t("authorityMade", { name }));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const subject = Object.fromEntries(about.flatMap((name) => (field(name) ? [[name, field(name)]] : [])));
    create.mutate({
      project: project.slug,
      body: {
        ...{ name: field("name"), kind, keyKind, subject },
        ...(kind === "intermediate" && { parent }),
        permitted: linesOf(form.get("permitted")),
        excluded: linesOf(form.get("excluded")),
        ...(field("days") && { days: Number(field("days")) }),
        ...(field("pathLength") && { pathLength: Number(field("pathLength")) }),
      },
    });
  };
  const problem = (name: string) => fieldProblem(create.error, name);
  const atField = ["permitted", "excluded", "pathLength", "parent"].some(problem);
  return (
    <Dialog open wide onClose={onClose} title={t("newAuthority")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!create.error && !atField && <Notice tone="bad">{text(create.error)}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={common("name")}>
            <Input name="name" required maxLength={64} />
          </Field>
          <Field label={t("kind")} hint={t(`kindHints.${kind}`)}>
            <Select
              label={t("kind")}
              value={kind}
              onChange={setKind}
              options={kinds
                .filter((value) => value !== "intermediate" || parents.length > 0)
                .map((value) => ({ value, label: t(`kinds.${value}`) }))}
            />
          </Field>
          {kind === "intermediate" && (
            <Field label={t("parent")} error={problem("parent")}>
              <Select
                label={t("parent")}
                value={parent}
                onChange={setParent}
                options={parents.map(({ id, name }) => ({ value: id, label: <bdi>{name}</bdi> }))}
              />
            </Field>
          )}
          <Field label={t("keyKind")}>
            <Select
              label={t("keyKind")}
              value={keyKind}
              onChange={setKeyKind}
              options={certificateKeyNames.map((value) => ({ value, label: <bdi>{certificateKeys[value]}</bdi> }))}
            />
          </Field>
          <Field label={t("permitted")} hint={t("permittedHint")} error={problem("permitted")}>
            <Textarea name="permitted" rows={2} dir="ltr" spellCheck={false} placeholder="shop.internal" />
          </Field>
          <Field label={t("excluded")} hint={t("excludedHint")} error={problem("excluded")}>
            <Textarea name="excluded" rows={2} dir="ltr" spellCheck={false} />
          </Field>
          <Field label={t("days")}>
            <Input
              name="days"
              type="number"
              min={1}
              max={9125}
              placeholder={kind === "root" ? "3650" : "1095"}
              dir="ltr"
            />
          </Field>
          <Field label={t("pathLength")} hint={t("pathLengthHint")} error={problem("pathLength")}>
            <Input
              name="pathLength"
              type="number"
              min={0}
              max={10}
              placeholder={kind === "root" ? "1" : "0"}
              dir="ltr"
            />
          </Field>
        </div>
        <Advanced>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-3 font-medium">{t("about")}</legend>
            {about.map((name) => (
              <Field key={name} label={t(`subject.${name}`)} optional={common("optional")}>
                <Input
                  name={name}
                  maxLength={name === "country" ? 2 : 64}
                  {...(name === "country" && { pattern: "[A-Z]{2}", placeholder: "LY", dir: "ltr" })}
                />
              </Field>
            ))}
          </fieldset>
        </Advanced>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {t("make")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export function BringAuthority({ onClose }: { onClose: () => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const bring = useChange(contract.authorities.import, {
    quiet: true,
    onDone: ({ name }) => {
      say(t("authorityMade", { name }));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const {
      name = "",
      certificate = "",
      key = "",
    } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    bring.mutate({ project: project.slug, body: { name, certificate, key } });
  };
  const problem = (name: string) => fieldProblem(bring.error, name);
  return (
    <Dialog open onClose={onClose} title={t("bringAuthority")} description={t("bringAuthorityText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!bring.error && !problem("certificate") && !problem("key") && <Notice tone="bad">{text(bring.error)}</Notice>}
        <Field label={common("name")}>
          <Input name="name" required maxLength={64} />
        </Field>
        <Field label={t("certificate")} hint={t("bringHint")} error={problem("certificate")}>
          <Textarea name="certificate" required rows={5} dir="ltr" spellCheck={false} />
        </Field>
        <Field label={t("privateKey")} hint={t("authorityKeyHint")} error={problem("key")}>
          <Textarea name="key" required rows={4} dir="ltr" spellCheck={false} autoComplete="off" />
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

/** One of ours that somebody outside signs: the request goes out, and their certificate comes in. */
export function InstallCertificate({ of: one, onClose }: { of: Authority; onClose: () => void }) {
  const t = useTranslations("certificates");
  const text = useErrorText();
  const project = useProject();
  const place = { project: project.slug, authority: one.id };
  const { data } = useApi(contract.authorities.get, place);
  const request = data?.versions.find(({ state }) => state === "waiting")?.request;
  const install = useChange(contract.authorities.install, {
    quiet: true,
    onDone: () => {
      say(t("installed"));
      onClose();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    install.mutate({ ...place, body: { certificate: String(new FormData(event.currentTarget).get("certificate")) } });
  };
  const problem = fieldProblem(install.error, "certificate");
  return (
    <Dialog open onClose={onClose} title={t("install")} description={t("installText")}>
      <form onSubmit={submit} className="grid gap-4">
        {!!install.error && !problem && <Notice tone="bad">{text(install.error)}</Notice>}
        <Button
          className="justify-self-start"
          icon={<Download className="size-4" />}
          disabled={!request}
          onClick={() => saveFile(`${fileOf(one.name)}.csr`, request!)}
        >
          {t("requestFile")}
        </Button>
        <Field label={t("certificate")} hint={t("bringHint")} error={problem}>
          <Textarea name="certificate" required rows={6} dir="ltr" spellCheck={false} />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={install.isPending}>
            {t("install")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
