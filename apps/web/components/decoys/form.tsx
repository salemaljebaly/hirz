"use client";
import { type Answer, contract, type DecoyKind, decoyKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { WithConnection } from "@/components/connections/with-connection";
import { KindDialog } from "@/components/kind-dialog";
import { PlaceFields, usePlace } from "@/components/place-fields";
import { SettingsFields, useSettingsForm } from "@/components/settings-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Code, Notice, Skeleton } from "@/components/ui/parts";
import { useChange, useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";

export type Decoy = Answer<typeof contract.decoys.list>["items"][number];

export function DecoyForm({ onClose }: { onClose: () => void }) {
  const t = useTranslations("decoys");
  return (
    <KindDialog
      kinds={decoyKinds}
      titles={{
        ...{ new: t("new"), choose: t("chooseText"), find: t("new"), text: t("newText") },
        one: (name) => t("plantOne", { name }),
      }}
      onClose={onClose}
    >
      {(kind) => (
        <WithConnection title={decoyKinds[kind].title} needed={decoyKinds[kind].connection}>
          {(given) => <Details kind={kind} onClose={onClose} {...given} />}
        </WithConnection>
      )}
    </KindDialog>
  );
}

function Details({
  kind,
  connection,
  field,
  another,
  onClose,
}: {
  kind: DecoyKind;
  connection: string;
  field: ReactNode;
  another: ReactNode;
  onClose: () => void;
}) {
  const t = useTranslations("decoys");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const facts = decoyKinds[kind];
  const form = useSettingsForm(facts.settings);
  const place = usePlace("first");
  const [name, setName] = useState<string>(facts.title);
  const create = useChange(contract.decoys.create, { onDone: onClose, quiet: true });
  const names = [...Object.values(facts.fields), ...(form.draft.trap ? [facts.trap] : [])];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { environment, path } = place;
    create.mutate({
      project: project.slug,
      body: { name, kind, connection, environment, path, settings: form.read() },
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!create.error && <Notice tone="bad">{text(create.error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")} hint={t("nameHint")}>
          <Input value={name} onValueChange={(next) => setName(String(next))} required maxLength={100} />
        </Field>
        {field}
        <PlaceFields place={place} hint={t("folderHint")} />
      </div>
      <SettingsFields form={form} of={`decoy_${kind}`} error={create.error} />
      <p className="text-[13px] text-muted">{t.rich("writes", { names: () => <Code>{names.join(", ")}</Code> })}</p>
      <div className="flex">{another}</div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending}>
          {t("plant")}
        </Button>
      </DialogActions>
    </form>
  );
}

/** Who tried it, newest first. */
export function DecoyUses({ decoy, onClose }: { decoy: Decoy; onClose: () => void }) {
  const t = useTranslations("decoys");
  const common = useTranslations("common");
  const { full } = useDates();
  const project = useProject();
  const { rows, loading, more, onMore, loadingMore } = usePages(contract.decoys.uses, {
    project: project.slug,
    decoy: decoy.id,
  });
  return (
    <Dialog open wide onClose={onClose} title={decoy.name} description={t("usesText")}>
      {loading ? (
        <Skeleton className="h-32 rounded-lg" />
      ) : !rows.length ? (
        <p className="rounded-lg bg-sunken p-4 text-center text-muted">{t("quiet")}</p>
      ) : (
        <div className="grid gap-3">
          <ul className="divide-y divide-line rounded-lg border border-line">
            {rows.map((use) => (
              <li key={use.id} className="grid gap-0.5 px-3 py-2.5">
                <span className="flex flex-wrap items-center gap-x-3">
                  <Code className="font-medium">{use.address ?? t("noAddress")}</Code>
                  <time dateTime={use.at} className="text-[13px] text-muted">
                    {full(use.at)}
                  </time>
                </span>
                <bdi className="text-[13px] break-all text-muted">
                  {[use.what, use.client].filter(Boolean).map(apart).join(" · ")}
                </bdi>
              </li>
            ))}
          </ul>
          {more && (
            <Button className="justify-self-center" busy={loadingMore} onClick={onMore}>
              {common("showMore")}
            </Button>
          )}
        </div>
      )}
    </Dialog>
  );
}
