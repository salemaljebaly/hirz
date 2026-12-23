"use client";
import { contract } from "@hirz/contracts";
import { CheckCheck, ExternalLink, RotateCw, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Place } from "@/components/place-fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Code, Notice, Skeleton } from "@/components/ui/parts";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { type Leak, LeakState, useLeakTitle } from "./findings";

/** While a rotation is at work, the answer is a matter of seconds. */
const changing = (one: Leak) =>
  one.state === "open" && !!one.secret?.rotation && ["new", "rotating", "overlap"].includes(one.secret.rotation.state);

export function LeakDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations("leaks");
  const titleOf = useLeakTitle();
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [asked, setAsked] = useState(false);
  const { data: one, error } = useApi(
    contract.leaks.get,
    { project: project.slug, leak: id },
    { refetchInterval: (now) => (now && now.state === "open" && (asked || changing(now)) ? 1500 : 15_000) },
  );
  const reopen = useChange(contract.leaks.reopen);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <bdi>{one ? titleOf(one) : t("findings")}</bdi>
          {one && <LeakState of={one} />}
        </span>
      }
    >
      {error && !one ? (
        <Notice tone="bad">{text(error)}</Notice>
      ) : !one ? (
        <Skeleton className="h-48 rounded-lg" />
      ) : (
        <div className="grid gap-6">
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
            <dt className="text-muted">{t("where")}</dt>
            <dd>
              <a
                href={one.link}
                target="_blank"
                rel="noreferrer"
                className="inline-flex flex-wrap items-center gap-x-1.5 break-all underline-offset-4 hover:underline"
              >
                <bdi>{one.repository.name}</bdi>
                <bdi className="font-mono text-[13px]">{`${one.path}:${one.line}`}</bdi>
                <ExternalLink className="size-3.5 text-muted" aria-hidden />
              </a>
            </dd>
            <dt className="text-muted">{t("who")}</dt>
            <dd>
              <bdi>{one.author}</bdi>
              {" · "}
              <time dateTime={one.committedAt} title={full(one.committedAt)}>
                {ago(one.committedAt)}
              </time>
              {" · "}
              <Code>{one.commit.slice(0, 8)}</Code>
            </dd>
            <dt className="text-muted">{t("looksLike")}</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {one.name && <Code>{one.name}</Code>}
              <Code>{one.shown}</Code>
            </dd>
            {one.secret && (
              <>
                <dt className="text-muted">{t("secret")}</dt>
                <dd>
                  <bdi className="font-medium">{one.secret.name}</bdi> <Place of={one.secret} />
                </dd>
              </>
            )}
          </dl>
          {one.state === "open" ? (
            <Answers of={one} asked={asked} onAsked={() => setAsked(true)} />
          ) : (
            <>
              <Notice tone={one.state === "changed" ? "good" : "info"}>
                <p className="font-medium">{t(`closed.${one.state}`)}</p>
                {one.closed && (
                  <p className="text-[13px]">
                    <bdi>{one.closed.by}</bdi>
                    {" · "}
                    {ago(one.closed.at)}
                    {one.closed.note && (
                      <>
                        {" · "}
                        <bdi>{one.closed.note}</bdi>
                      </>
                    )}
                  </p>
                )}
              </Notice>
              {project.can("scanning.manage") && (
                <div>
                  <Button
                    busy={reopen.isPending}
                    onClick={() => reopen.mutate({ project: project.slug, leak: one.id })}
                  >
                    {t("reopen")}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** What can be done about it, the best way first. */
function Answers({ of: one, asked, onAsked }: { of: Leak; asked: boolean; onAsked: () => void }) {
  const t = useTranslations("leaks");
  const project = useProject();
  const [saying, setSaying] = useState(false);
  const close = useChange(contract.leaks.close);
  const rotate = useChange(contract.rotations.rotate, { onDone: onAsked });
  const { secret } = one;
  const rotation = secret?.rotation;
  const manage = project.can("scanning.manage");
  if (saying) return <MayStay of={one} onClose={() => setSaying(false)} />;
  return (
    <section className="grid gap-4">
      <div className="grid gap-1">
        <h3 className="font-semibold">{t("todo")}</h3>
        <p className="text-muted">{t(rotation ? "byRotation" : secret ? "byHand" : "elsewhere")}</p>
      </div>
      {rotation ? (
        rotation.state === "failing" ? (
          <Notice tone="bad">{t("rotationFails", { name: rotation.name })}</Notice>
        ) : asked || changing(one) ? (
          <Notice tone="info">
            <span role="status">{t("changing")}</span>
          </Notice>
        ) : null
      ) : secret && project.can("secrets.write") ? (
        <NewValue of={one} secret={secret} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        {rotation && project.can("rotations.manage") && (
          <Button
            look="primary"
            icon={<RotateCw className="size-4" />}
            busy={rotate.isPending || (asked && rotation.state !== "failing")}
            onClick={() => rotate.mutate({ project: project.slug, rotation: rotation.id, body: { cut: true } })}
          >
            {t("changeNow")}
          </Button>
        )}
        {manage && !secret && (
          <Button
            look="primary"
            icon={<CheckCheck className="size-4" />}
            busy={close.isPending}
            onClick={() => close.mutate({ project: project.slug, leak: one.id, body: { as: "changed" } })}
          >
            {t("isChanged")}
          </Button>
        )}
        {manage && <Button onClick={() => setSaying(true)}>{t("mayStay")}</Button>}
      </div>
    </section>
  );
}

const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
/** 32 characters that nobody guesses, and that every program takes. */
const randomValue = () => {
  // Those that do not divide evenly would make some letters more frequent.
  const fair = [...crypto.getRandomValues(new Uint8Array(256))].filter((byte) => byte < 256 - (256 % letters.length));
  return fair
    .slice(0, 32)
    .map((byte) => letters[byte % letters.length])
    .join("");
};

function NewValue({ of: one, secret }: { of: Leak; secret: NonNullable<Leak["secret"]> }) {
  const t = useTranslations("leaks");
  const project = useProject();
  const [value, setValue] = useState("");
  const write = useChange(contract.secrets.write);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { environment, path, name } = secret;
    write.mutate({
      project: project.slug,
      body: {
        ...{ environment, path, secrets: [{ name, value }] },
        message: t("message", { name, repository: one.repository.name }),
      },
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field label={t("newValue", { name: secret.name })} className="min-w-60 grow">
        <Input
          value={value}
          onValueChange={(next) => setValue(String(next))}
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          required
        />
      </Field>
      <Button icon={<Sparkles className="size-4" />} onClick={() => setValue(randomValue())}>
        {t("makeOne")}
      </Button>
      <Button type="submit" look="primary" busy={write.isPending} disabled={!value}>
        {t("save")}
      </Button>
    </form>
  );
}

function MayStay({ of: one, onClose }: { of: Leak; onClose: () => void }) {
  const t = useTranslations("leaks");
  const common = useTranslations("common");
  const project = useProject();
  const close = useChange(contract.leaks.close, { onDone: onClose });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const note = String(new FormData(event.currentTarget).get("note")).trim();
    close.mutate({ project: project.slug, leak: one.id, body: { as: "fine", ...(note && { note }) } });
  };
  return (
    <form onSubmit={submit}>
      <Field label={t("why")} hint={t("whyHint")} optional={common("optional")}>
        <Textarea name="note" rows={2} maxLength={500} />
      </Field>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={close.isPending}>
          {t("mayStay")}
        </Button>
      </DialogActions>
    </form>
  );
}
