"use client";
import { type Answer, canSign, contract, type SigningUse } from "@hirz/contracts";
import { Clock, FileBadge, X } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Notice, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced } from "@/lib/advanced";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";
import type { Key } from "./form";

type Signer = Answer<typeof contract.keys.signers>["items"][number];
/** Every tool, and whether others see whose signature it is by a certificate. */
const tools = { jar: true, exe: true, image: false, git: false, rpm: false, pkcs11: true } as const;
type Tool = keyof typeof tools;
const useOf = (tool: Tool): SigningUse => (tool === "git" || tool === "rpm" ? "gpg" : tool);
const toolsFor = ({ kind }: Key) => (Object.keys(tools) as Tool[]).filter((tool) => canSign(useOf(tool), kind));
export const canSignSoftware = (key: Key) => key.state === "on" && !key.kmip && toolsFor(key).length > 0;

const commands = (tool: Tool, project: string, key: string): string => {
  const place = `hirz://${project}/${key}`;
  const owner = `hirz sign gpg-key ${key} --owner "Shop <releases@example.com>" > ${key}.asc`;
  return {
    jar: `hirz sign jar shop.jar ${key}`,
    exe: `hirz sign exe setup.exe ${key}`,
    image: `cosign sign --key ${place} registry.example.com/shop@sha256:…`,
    git: `git config gpg.program hirz-gpg\ngit config user.signingkey ${place}\ngit config commit.gpgsign true\n${owner}`,
    rpm: `rpmsign --define "_openpgp_sign gpg" --define "__gpg $(command -v hirz-gpg)" \\\n  --key-id ${place} --addsign shop.rpm\n${owner}`,
    pkcs11: "hirz sign module",
  }[tool];
};

/** From a key to signed software: whose signature it is, who says yes, and the command. */
export function SignSoftware({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("software");
  const project = useProject();
  const possible = toolsFor(key);
  const [tool, setTool] = useState(possible[0]!);
  const { data } = useApi(contract.keys.signers, { project: project.slug });
  const signer = data?.items.find(({ id }) => id === key.id);
  return (
    <Dialog open wide onClose={onClose} title={t("title")} description={t("text")}>
      <div className="grid gap-5">
        <Field label={t("what")}>
          <Select
            label={t("what")}
            value={tool}
            onChange={setTool}
            options={possible.map((value) => ({ value, label: t(`tools.${value}.title`) }))}
          />
        </Field>
        {tools[tool] && (data ? <Certificate of={key} signer={signer} /> : <Skeleton className="h-16" />)}
        {key.approval.length > 0 && <Permits of={key} />}
        <section className="grid gap-2">
          <h3 className="font-medium">{t("run")}</h3>
          <p className="text-[13px] text-muted">{t(`tools.${tool}.text`)}</p>
          <CopyBlock value={commands(tool, project.slug, key.name)} />
        </section>
      </div>
    </Dialog>
  );
}

function Certificate({ of: key, signer }: { of: Key; signer: Signer | undefined }) {
  const t = useTranslations("software");
  const project = useProject();
  const [elsewhere, setElsewhere] = useState(false);
  if (signer?.certificate)
    return (
      <p className="flex flex-wrap items-center gap-2 text-[13px]">
        <FileBadge className="size-4 text-good" aria-hidden />
        {t("hasCertificate")}
        <Link
          href={`/projects/${project.slug}/certificates` as "/"}
          className="font-medium underline underline-offset-2 hover:text-muted"
        >
          {t("seeCertificate")}
        </Link>
      </p>
    );
  if (!project.can("keys.manage")) return <Notice tone="warn">{t("noCertificate")}</Notice>;
  return (
    <section className="grid gap-3 rounded-lg border border-line p-4">
      <div className="grid gap-1">
        <h3 className="font-medium">{t("whose")}</h3>
        <p className="text-[13px] text-muted">{t(elsewhere ? "elsewhereText" : "ownText")}</p>
      </div>
      {elsewhere ? <AskElsewhere of={key} /> : <OwnCertificate of={key} />}
      <Button size="sm" look="ghost" className="justify-self-start" onClick={() => setElsewhere(!elsewhere)}>
        {t(elsewhere ? "own" : "elsewhere")}
      </Button>
    </section>
  );
}

const profileName = "software";
/** One button, also for whoever has no authority yet: it makes what is missing. */
function OwnCertificate({ of: key }: { of: Key }) {
  const t = useTranslations("software");
  const text = useErrorText();
  const project = useProject();
  const { organization } = useSession();
  const place = { project: project.slug };
  const manage = project.can("certificates.manage");
  const profiles = useApi(contract.certificateProfiles.list, place);
  const authorities = useApi(contract.authorities.list, place, { enabled: manage });
  const quiet = { quiet: true };
  const start = useChange(contract.authorities.start, quiet);
  const add = useChange(contract.certificateProfiles.create, quiet);
  const create = useChange(contract.certificates.create, {
    ...quiet,
    onDone: ({ certificate }) => say(t(certificate ? "certified" : "asked")),
  });
  const ready = profiles.data?.items.find(({ usages }) => usages.includes("code"));
  if (!profiles.data || (manage && !authorities.data)) return <Skeleton className="h-10" />;
  if (!ready && !manage) return <Notice tone="warn">{t("noRule")}</Notice>;
  const make = async (commonName: string) => {
    let profile = ready?.id;
    if (!profile) {
      const signs = authorities.data?.items.find(({ kind, state }) => kind === "intermediate" && state === "on");
      const authority =
        signs?.id ??
        (await start.mutateAsync({ ...place, body: { name: (organization?.name ?? commonName).slice(0, 50) } }))
          .authority.id;
      const body = { name: profileName, authority, usages: ["code" as const], days: 365, maxDays: 398 };
      profile = (await add.mutateAsync({ ...place, body })).id;
    }
    await create.mutateAsync({ ...place, body: { key: key.name, profile, commonName } });
  };
  const error = start.error ?? add.error ?? create.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // What goes wrong is shown from the change that it went wrong in.
    make(String(new FormData(event.currentTarget).get("commonName"))).catch(() => {});
  };
  return (
    <form onSubmit={submit} className="grid gap-3">
      {!!error && !fieldProblem(error, "commonName") && <Notice tone="bad">{text(error)}</Notice>}
      <Field label={t("signer")} hint={t("signerHint")} error={fieldProblem(error, "commonName")}>
        <Input name="commonName" required maxLength={64} defaultValue={organization?.name.slice(0, 64) ?? ""} />
      </Field>
      <Button
        type="submit"
        look="primary"
        className="justify-self-start"
        busy={start.isPending || add.isPending || create.isPending}
      >
        {t("make")}
      </Button>
    </form>
  );
}

function AskElsewhere({ of: key }: { of: Key }) {
  const t = useTranslations("software");
  const text = useErrorText();
  const project = useProject();
  const { organization } = useSession();
  const { mutate, data, error, isPending } = useChange(contract.keys.certificateRequest, { quiet: true });
  if (data)
    return (
      <div className="grid gap-2">
        <CopyBlock value={data.request} />
        <p className="text-[13px] text-muted">{t("bringBack")}</p>
      </div>
    );
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("organization"));
    const country = String(form.get("country")).toUpperCase();
    mutate({
      ...{ project: project.slug, key: key.id },
      body: { commonName: name, organization: name, ...(country && { country }) },
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-3">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <Field label={t("signer")} hint={t("signerElsewhereHint")}>
          <Input name="organization" required maxLength={64} defaultValue={organization?.name.slice(0, 64) ?? ""} />
        </Field>
        <Field label={t("country")}>
          <Input name="country" pattern="[A-Za-z]{2}" maxLength={2} placeholder="LY" dir="ltr" />
        </Field>
      </div>
      <Button type="submit" look="primary" className="justify-self-start" busy={isPending}>
        {t("makeRequest")}
      </Button>
    </form>
  );
}

/** Who may sign right now, and the way to ask for it. */
function Permits({ of: key }: { of: Key }) {
  const t = useTranslations("software");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { ago } = useDates();
  const place = { project: project.slug, key: key.id };
  const { data } = useApi(contract.keys.permits, place);
  const end = useChange(contract.keys.endPermit);
  const ask = useChange(contract.keys.askToSign, { quiet: true });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const number = (name: string) => form.get(name) && { [name]: Number(form.get(name)) };
    ask.mutate({
      ...place,
      body: { reason: String(form.get("reason")), ...number("signatures"), ...number("hours") },
    });
  };
  return (
    <section className="grid gap-3 rounded-lg border border-line p-4">
      <div className="grid gap-1">
        <h3 className="font-medium">{t("yes")}</h3>
        <p className="text-[13px] text-muted">{t("yesText")}</p>
      </div>
      {!!data?.items.length && (
        <ul className="grid gap-2">
          {data.items.map((permit) => (
            <li key={permit.id} className="flex items-center gap-2 text-[13px]">
              <Clock className="size-4 shrink-0 text-good" aria-hidden />
              <span className="grow">
                <bdi className="font-medium">{permit.who}</bdi> · <bdi>{permit.reason}</bdi> ·{" "}
                {t("left", { left: permit.signatures - permit.used, when: ago(permit.endsAt) })}
              </span>
              {project.can("keys.manage") && (
                <IconButton
                  label={common("removeOne", { name: permit.who })}
                  icon={<X className="size-4" />}
                  onClick={() => end.mutate({ ...place, permit: permit.id })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {ask.data ? (
        <Notice tone="good">
          {t("waits")}{" "}
          <Link
            href={`/requests/${project.slug}/${ask.data.request}` as "/"}
            className="font-medium underline underline-offset-2"
          >
            {t("seeRequest")}
          </Link>
        </Notice>
      ) : (
        project.can("keys.sign") && (
          <form onSubmit={submit} className="grid gap-3">
            {!!ask.error && <Notice tone="bad">{text(ask.error)}</Notice>}
            <Field label={t("reason")} hint={t("reasonHint")}>
              <Input name="reason" required maxLength={500} placeholder={t("reasonExample")} />
            </Field>
            <Advanced>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t("signatures")}>
                  <Input name="signatures" type="number" min={1} max={1000} placeholder="1" dir="ltr" />
                </Field>
                <Field label={t("hours")}>
                  <Input name="hours" type="number" min={1} max={168} placeholder="8" dir="ltr" />
                </Field>
              </div>
            </Advanced>
            <Button type="submit" className="justify-self-start" busy={ask.isPending}>
              {t("ask")}
            </Button>
          </form>
        )
      )}
    </section>
  );
}
