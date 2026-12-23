"use client";
import { type Answer, contract } from "@hirz/contracts";
import { AppWindow, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Empty, Setting } from "@/components/ui/parts";
import { Pairs, RecordCard } from "@/components/ui/record";
import { useApi, useChange } from "@/lib/api";
import { useActionName } from "@/lib/words";

type Program = Answer<typeof contract.oauthApps.list>["items"][number];

/** Programs of the organisation's own that act for the people who allow it. */
export function ProgramSettings() {
  const t = useTranslations("settings.programs");
  const common = useTranslations("common");
  const { data } = useApi(contract.oauthApps.list);
  const [open, setOpen] = useState<Program | "new">();
  const [removing, setRemoving] = useState<Program>();
  const [ready, setReady] = useState<{ id: string; secret: string }>();
  const remove = useChange(contract.oauthApps.delete, { onDone: () => setRemoving(undefined) });
  const add = (
    <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
      {t("new")}
    </Button>
  );
  return (
    <Setting title={t("title")} description={t("text")}>
      {data && !data.items.length ? (
        <Empty icon={<AppWindow />} title={t("empty")} action={add} />
      ) : (
        <>
          {data?.items.map((program) => (
            <RecordCard
              key={program.id}
              title={program.name}
              text={t("allowedBy", { count: program.people })}
              actions={
                <>
                  <Button size="sm" onClick={() => setOpen(program)}>
                    {common("edit")}
                  </Button>
                  <IconButton
                    label={t("remove", { name: program.name })}
                    icon={<Trash2 className="size-4" />}
                    onClick={() => setRemoving(program)}
                  />
                </>
              }
            />
          ))}
          {add}
        </>
      )}
      {open && (
        <ProgramDrawer program={open === "new" ? null : open} onClose={() => setOpen(undefined)} onReady={setReady} />
      )}
      {ready && (
        <Dialog open wide onClose={() => setReady(undefined)} title={t("ready")} description={t("readyText")}>
          <Pairs
            items={[
              { name: t("clientId"), value: <CopyBlock value={ready.id} /> },
              { name: t("clientSecret"), value: <CopyBlock value={ready.secret} /> },
            ]}
          />
        </Dialog>
      )}
      {removing && (
        <Confirm
          open
          onClose={() => setRemoving(undefined)}
          title={t("remove", { name: removing.name })}
          description={t("removeText")}
          action={common("remove")}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ app: removing.id })}
        />
      )}
    </Setting>
  );
}

function ProgramDrawer({
  program,
  onClose,
  onReady,
}: {
  program: Program | null;
  onClose: () => void;
  onReady: (ready: { id: string; secret: string }) => void;
}) {
  const t = useTranslations("settings.programs");
  const common = useTranslations("common");
  const actionName = useActionName();
  const { data: actions } = useApi(contract.organizations.actions);
  const names = actions ? Object.keys({ ...actions.project, ...actions.organization }) : [];
  const [scopes, setScopes] = useState(program?.scopes ?? ["secrets.list", "secrets.read"]);
  const [mayExchange, setMayExchange] = useState(program?.mayExchange ?? false);
  const done = (made: Program & { clientSecret: string | null }) => {
    onClose();
    if (made.clientSecret) onReady({ id: made.id, secret: made.clientSecret });
  };
  const create = useChange(contract.oauthApps.create, { onDone: done });
  const update = useChange(contract.oauthApps.update, { onDone: done });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const body = {
      name: form.name!,
      redirectUris: (form.addresses ?? "").split(/\s+/).filter(Boolean),
      scopes,
      mayExchange,
      tokenSeconds: Number(form.minutes) * 60,
    };
    if (program) update.mutate({ app: program.id, body });
    else create.mutate({ body });
  };
  return (
    <Drawer open wide onClose={onClose} title={program?.name ?? t("new")} description={t("newText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")}>
          <Input name="name" required maxLength={100} defaultValue={program?.name} />
        </Field>
        <Field label={t("addresses")} hint={t("addressesHint")}>
          <Textarea
            name="addresses"
            dir="ltr"
            placeholder="https://app.example.com/callback"
            defaultValue={program?.redirectUris.join("\n")}
            className="font-mono text-[13px]"
          />
        </Field>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-[13px] font-medium">{t("scopes")}</legend>
          <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border border-line p-3 sm:grid-cols-2">
            {names.map((action) => (
              <Checkbox
                key={action}
                label={actionName(action)}
                checked={scopes.includes(action)}
                onCheckedChange={(on) => setScopes(on ? [...scopes, action] : scopes.filter((s) => s !== action))}
              />
            ))}
          </div>
        </fieldset>
        <Toggle label={t("exchange")} hint={t("exchangeHint")} checked={mayExchange} onCheckedChange={setMayExchange} />
        <Field label={t("minutes")}>
          <Input
            name="minutes"
            type="number"
            min={1}
            max={1440}
            required
            defaultValue={Math.round((program?.tokenSeconds ?? 3600) / 60)}
            dir="ltr"
          />
        </Field>
        {program && (
          <Button
            className="justify-self-start"
            busy={update.isPending}
            onClick={() => update.mutate({ app: program.id, body: { newSecret: true } })}
          >
            {t("newSecret")}
          </Button>
        )}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" disabled={!scopes.length} busy={create.isPending || update.isPending}>
            {common("save")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}
