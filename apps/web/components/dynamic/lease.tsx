"use client";
import { type Answer, contract, dynamicKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { DurationSelect, useLasts } from "@/components/ui/duration";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Pairs } from "@/components/ui/record";
import { useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { wordsFor } from "@/lib/settings-fields";
import { type DynamicSecret, usualTimes } from "./form";

type Leased = Answer<typeof contract.dynamic.lease>;

/** A credential of one's own. It is on the screen until the window closes, and nowhere after that. */
export function GetLease({ secret, onClose }: { secret: DynamicSecret; onClose: () => void }) {
  const t = useTranslations("dynamic");
  const common = useTranslations("common");
  const fields = useTranslations("fields");
  const text = useErrorText();
  const lasts = useLasts();
  const { full } = useDates();
  const project = useProject();
  const [seconds, setSeconds] = useState(secret.usual);
  const [leased, setLeased] = useState<Leased>();
  const lease = useChange(contract.dynamic.lease, { onDone: setLeased, quiet: true });
  const facts = dynamicKinds[secret.kind] as { shortest?: number };
  const nameOf = (field: string) => {
    const key = wordsFor("lease", field).find((one) => fields.has(`labels.${one}` as "labels.url"));
    return key ? fields(`labels.${key}` as "labels.url") : field;
  };
  if (leased)
    return (
      <Drawer
        open
        wide
        onClose={onClose}
        title={t("yours", { name: secret.name })}
        description={t("yoursText", { when: full(leased.expiresAt) })}
      >
        <div className="grid gap-5">
          <Pairs
            items={Object.entries(leased.fields).map(([name, { value }]) => ({
              name: nameOf(name),
              value: <CopyBlock value={value} label={common("copyOne", { name: nameOf(name) })} />,
            }))}
          />
          {secret.ends === "itself" && <Notice tone="warn">{t("endsItself")}</Notice>}
          <div className="flex justify-end">
            <Button look="primary" onClick={onClose}>
              {t("haveIt")}
            </Button>
          </div>
        </div>
      </Drawer>
    );
  return (
    <Drawer open onClose={onClose} title={t("getTitle", { name: secret.name })} description={t("getText")}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          lease.mutate({ project: project.slug, dynamic: secret.id, body: { seconds } });
        }}
      >
        {!!lease.error && <Notice tone="bad">{text(lease.error)}</Notice>}
        <Field label={t("howLong")} hint={t("atMost", { time: lasts(secret.longest) })}>
          <DurationSelect
            label={t("howLong")}
            value={seconds}
            onChange={setSeconds}
            choices={usualTimes.filter((time) => time <= secret.longest && time >= (facts.shortest ?? 0))}
          />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={lease.isPending}>
            {t("get")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}

/** What servers have to trust before they let these keys in. */
export function TrustKey({ publicKey, onClose }: { publicKey: string; onClose: () => void }) {
  const t = useTranslations("dynamic");
  return (
    <Drawer open wide onClose={onClose} title={t("trust")} description={t("trustText")}>
      <div className="grid gap-4">
        <CopyBlock value={publicKey} />
        <p className="text-muted">{t("trustThen")}</p>
        <CopyBlock value="TrustedUserCAKeys /etc/ssh/hirz-ca.pub" />
      </div>
    </Drawer>
  );
}
