"use client";
import { contract, type KeyUse, keyFacts } from "@hirz/contracts";
import type { ProjectAction } from "@hirz/permissions";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Notice, Skeleton } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import type { Key } from "./form";

const base64 = (text: string) =>
  btoa(Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join(""));
/** What was encrypted may be no text at all. Then it stays base64. */
const textOf = (from: string) => {
  const bytes = Uint8Array.from(atob(from), (letter) => letter.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return from;
  }
};
const works = {
  encrypt: { encrypt: "keys.encrypt", decrypt: "keys.decrypt" },
  sign: { sign: "keys.sign", verify: "keys.verify" },
  mac: { mac: "keys.sign", verifyMac: "keys.verify" },
  // It is for programs, and there is nothing to type.
  agree: {},
} as const satisfies Record<KeyUse, object>;
type Work = "encrypt" | "decrypt" | "sign" | "verify" | "mac" | "verifyMac";
type Result = { text: string } | { valid: boolean };

export const canTry = (use: KeyUse, can: (action: ProjectAction) => boolean) => Object.values(works[use]).some(can);
/** Encrypts, signs and checks in the browser of whoever wants to see it work, through the same routes that programs use. */
export function TryKey({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const project = useProject();
  const can = Object.entries(works[key.use]).flatMap(([work, action]) => (project.can(action) ? [work as Work] : []));
  const [work, setWork] = useState(can[0]!);
  return (
    <Drawer open wide onClose={onClose} title={key.name} description={keyFacts(key.kind).title}>
      <Tabs
        label={t("try")}
        tabs={can.map((value) => ({ value, title: t(`works.${value}`) }))}
        value={work}
        onChange={setWork}
      >
        <TryForm key={work} of={key} work={work} onClose={onClose} />
      </Tabs>
    </Drawer>
  );
}
function TryForm({ of: key, work, onClose }: { of: Key; work: Work; onClose: () => void }) {
  const t = useTranslations("keys");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const [result, setResult] = useState<Result>();
  const options = <A,>(show: (answer: A) => Result) => ({
    quiet: true,
    onDone: (answer: A) => setResult(show(answer)),
  });
  const calls = {
    encrypt: useChange(
      contract.keys.encrypt,
      options(({ ciphertext }) => ({ text: ciphertext })),
    ),
    decrypt: useChange(
      contract.keys.decrypt,
      options((answer) => ({ text: textOf(answer.text) })),
    ),
    sign: useChange(
      contract.keys.sign,
      options(({ signature }) => ({ text: signature })),
    ),
    verify: useChange(
      contract.keys.verify,
      options(({ valid }) => ({ valid })),
    ),
    mac: useChange(
      contract.keys.mac,
      options(({ mac }) => ({ text: mac })),
    ),
    verifyMac: useChange(
      contract.keys.verifyMac,
      options(({ valid }) => ({ valid })),
    ),
  };
  const { error, isPending } = calls[work];
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setResult(undefined);
    const form = new FormData(event.currentTarget);
    const [given, context, proof] = ["given", "context", "proof"].map((name) => String(form.get(name) ?? ""));
    const place = { project: project.slug, key: key.id };
    const message = base64(given!);
    if (work === "encrypt") calls.encrypt.mutate({ ...place, body: { text: message, context: context! } });
    if (work === "decrypt") calls.decrypt.mutate({ ...place, body: { ciphertext: given!.trim(), context: context! } });
    if (work === "sign") calls.sign.mutate({ ...place, body: { message } });
    if (work === "verify") calls.verify.mutate({ ...place, body: { message, signature: proof!.trim() } });
    if (work === "mac") calls.mac.mutate({ ...place, body: { message } });
    if (work === "verifyMac") calls.verifyMac.mutate({ ...place, body: { message, mac: proof!.trim() } });
  };
  const checks = work === "verify" || work === "verifyMac";
  const opens = work === "encrypt" || work === "decrypt";
  return (
    <form onSubmit={submit} className="grid gap-4 pt-4">
      <Field label={t(work === "decrypt" ? "ciphertext" : "message")}>
        <Textarea name="given" required rows={4} spellCheck={false} {...(work === "decrypt" && { dir: "ltr" })} />
      </Field>
      {opens && (
        <Field label={t("context")} hint={t("contextHint")} optional={common("optional")}>
          <Input name="context" maxLength={4096} spellCheck={false} />
        </Field>
      )}
      {checks && (
        <Field label={t(work === "verify" ? "signature" : "mac")}>
          <Textarea name="proof" required rows={3} dir="ltr" spellCheck={false} />
        </Field>
      )}
      <div aria-live="polite" className="grid gap-2 empty:hidden">
        {!!error && <Notice tone="bad">{text(error)}</Notice>}
        {result && "text" in result && <CopyBlock value={result.text} />}
        {result && "valid" in result && (
          <Notice tone={result.valid ? "good" : "bad"}>{t(result.valid ? "right" : "wrong")}</Notice>
        )}
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={isPending}>
          {t(`works.${work}`)}
        </Button>
      </DialogActions>
    </form>
  );
}

export function PublicKey({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const project = useProject();
  const { data } = useApi(contract.keys.publicKey, { project: project.slug, key: key.id });
  return (
    <Drawer open wide onClose={onClose} title={t("publicKey")} description={t("publicText")}>
      {data ? <CopyBlock value={data.pem} /> : <Skeleton className="h-32 rounded-lg" />}
    </Drawer>
  );
}

/** Shown once and only when somebody asks, because whoever has it does not need us any more. */
export function ExportKey({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const text = useErrorText();
  const project = useProject();
  const { mutate, data, error, isPending } = useChange(contract.keys.export, { quiet: true });
  return (
    <Drawer open wide onClose={onClose} title={t("export")} description={t("exportText")}>
      <div className="grid gap-3">
        {!!error && <Notice tone="bad">{text(error)}</Notice>}
        {data && <CopyBlock value={data.material} />}
      </div>
      {!data && (
        <DialogActions onCancel={onClose}>
          <Button
            look="danger"
            busy={isPending}
            onClick={() => mutate({ project: project.slug, key: key.id, body: {} })}
          >
            {t("exportNow")}
          </Button>
        </DialogActions>
      )}
    </Drawer>
  );
}
