"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Code } from "@/components/ui/parts";
import { useChange } from "@/lib/api";

export function GatewayForm({
  current,
  onClose,
  onMade,
}: {
  current?: { id: string; name: string };
  onClose: () => void;
  onMade?: (made: { token: string }) => void;
}) {
  const t = useTranslations("gateways");
  const common = useTranslations("common");
  const [name, setName] = useState(current?.name ?? "");
  const create = useChange(contract.gateways.create, { onDone: (made) => onMade?.(made) });
  const update = useChange(contract.gateways.update, { onDone: onClose });
  return (
    <Dialog open onClose={onClose} title={current ? t("rename") : t("new")} description={!current && t("newText")}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (current) update.mutate({ gateway: current.id, body: { name } });
          else create.mutate({ body: { name } });
        }}
      >
        <Field label={common("name")} hint={t("nameHint")}>
          <Input value={name} onValueChange={(next) => setName(String(next))} required maxLength={100} />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {current ? common("save") : common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** The two commands that start it. The token is on the screen once. */
export function StartGateway({ token, onClose }: { token: string; onClose: () => void }) {
  const t = useTranslations("gateways");
  const common = useTranslations("common");
  const settings = `-e HIRZ_URL=${location.origin} -e HIRZ_GATEWAY_TOKEN=${token}`;
  return (
    <Dialog open wide onClose={onClose} title={t("start")} description={t("startText")}>
      <div className="grid gap-4">
        <Field label={t("asProgram")}>
          <CopyBlock
            value={`export HIRZ_URL=${location.origin}\nexport HIRZ_GATEWAY_TOKEN=${token}\nhirz gateway --allow db.internal:5432`}
          />
        </Field>
        <Field label={t("asContainer")}>
          <CopyBlock
            value={`docker run -d --restart unless-stopped ${settings} hirz/cli gateway --allow db.internal:5432`}
          />
        </Field>
        <p className="text-muted">{t.rich("allow", { code: () => <Code>--allow</Code> })}</p>
        <div className="flex justify-end">
          <Button look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
