"use client";
import { contract } from "@hirz/contracts";
import { ArrowDown, ArrowUp, PencilLine, Plus, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Copy } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Toggle } from "@/components/ui/field";
import { Badge, Code, Page, Setting } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { fieldProblem, useApi, useChange } from "@/lib/api";
import { useProject } from "@/lib/project";

export default function ProjectSettingsPage() {
  const t = useTranslations("projectSettings");
  return (
    <Page title={t("title")}>
      <General />
      <Environments />
      <Rules />
      <Tags />
      <Advanced>
        <Key />
      </Advanced>
      <Danger />
      <MoreOptions what={t("moreWhat")} />
    </Page>
  );
}

function General() {
  const t = useTranslations("projectSettings");
  const common = useTranslations("common");
  const router = useRouter();
  const project = useProject();
  const update = useChange(contract.projects.update, {
    onDone: (next) => {
      say(common("saved"));
      if (next.slug !== project.slug) router.replace(`/projects/${next.slug}/settings`);
    },
  });
  const mine = project.can("project.update");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, slug, description, keepVersions } = Object.fromEntries(new FormData(event.currentTarget)) as Record<
      string,
      string | undefined
    >;
    update.mutate({
      project: project.id,
      // What is not on the screen is not sent, so it stays as it is.
      body: { name, slug, description, ...(keepVersions !== undefined && { keepVersions: Number(keepVersions) }) },
    });
  };
  return (
    <form onSubmit={submit}>
      <Setting
        title={t("general")}
        footer={
          mine && (
            <Button type="submit" look="primary" size="sm" busy={update.isPending}>
              {common("save")}
            </Button>
          )
        }
      >
        <fieldset disabled={!mine} className="grid gap-4 sm:grid-cols-2">
          <Field label={common("name")} error={fieldProblem(update.error, "name")}>
            <Input name="name" defaultValue={project.name} required maxLength={100} />
          </Field>
          <Advanced>
            <Field label={t("slug")} error={fieldProblem(update.error, "slug")}>
              <Input
                name="slug"
                defaultValue={project.slug}
                required
                dir="ltr"
                pattern="[a-z0-9][a-z0-9\-]*"
                className="font-mono text-[13px]"
              />
            </Field>
          </Advanced>
          <Field label={t("description")}>
            <Input name="description" defaultValue={project.description} maxLength={500} />
          </Field>
          <Advanced>
            <Field label={t("keep")} hint={t("keepHint")}>
              <Input
                name="keepVersions"
                type="number"
                min={0}
                max={1000}
                defaultValue={project.keepVersions}
                dir="ltr"
              />
            </Field>
          </Advanced>
        </fieldset>
        <Advanced>
          <p className="flex items-center gap-2 text-[13px] text-muted">
            {t("id")} <Code>{project.id}</Code>
            <Copy value={project.id} />
          </p>
        </Advanced>
      </Setting>
    </form>
  );
}

function Environments() {
  const t = useTranslations("projectSettings.environments");
  const common = useTranslations("common");
  const project = useProject();
  const mine = project.can("environments.manage");
  const [dialog, setDialog] = useState<{
    kind: "add" | "edit" | "delete";
    id?: string;
    name?: string;
    slug?: string;
  }>();
  const close = () => setDialog(undefined);
  const create = useChange(contract.projects.createEnvironment, { onDone: close });
  const update = useChange(contract.projects.updateEnvironment, { onDone: close });
  const remove = useChange(contract.projects.deleteEnvironment, { onDone: close });
  const list = [...project.environments].sort((a, b) => a.position - b.position);
  const move = async (from: number, to: number) => {
    const order = [...list];
    order.splice(to, 0, ...order.splice(from, 1));
    for (const [position, e] of order.entries())
      if (e.position !== position)
        await update.mutateAsync({ project: project.slug, environment: e.id, body: { position } }).catch(() => {});
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, slug } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const body = { name: name!, ...(slug && { slug }) };
    if (dialog?.id) update.mutate({ project: project.slug, environment: dialog.id, body });
    else create.mutate({ project: project.slug, body });
  };
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        mine && (
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ kind: "add" })}>
            {t("add")}
          </Button>
        )
      }
    >
      <ul className="divide-y divide-line rounded-lg border border-line">
        {list.map((e, i) => (
          <li key={e.id} className="flex items-center gap-3 px-3 py-2">
            <span className="font-medium">{e.name}</span>
            <Badge>
              <span dir="ltr">{e.slug}</span>
            </Badge>
            {mine && (
              <span className="ms-auto flex">
                <IconButton
                  label={t("up", { name: e.name })}
                  disabled={i === 0}
                  icon={<ArrowUp className="size-4" />}
                  onClick={() => move(i, i - 1)}
                />
                <IconButton
                  label={t("down", { name: e.name })}
                  disabled={i === list.length - 1}
                  icon={<ArrowDown className="size-4" />}
                  onClick={() => move(i, i + 1)}
                />
                <IconButton
                  label={t("edit", { name: e.name })}
                  icon={<PencilLine className="size-4" />}
                  onClick={() => setDialog({ kind: "edit", id: e.id, name: e.name, slug: e.slug })}
                />
                <IconButton
                  label={t("delete", { name: e.name })}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => setDialog({ kind: "delete", id: e.id, name: e.name, slug: e.slug })}
                />
              </span>
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={dialog?.kind === "add" || dialog?.kind === "edit"}
        onClose={close}
        title={dialog?.id ? t("edit", { name: dialog.name ?? "" }) : t("add")}
        {...(dialog?.id && { description: t("renameText") })}
      >
        <form onSubmit={submit} className="grid gap-4">
          <Field label={common("name")}>
            <Input name="name" defaultValue={dialog?.name} required maxLength={100} autoFocus />
          </Field>
          <Field label={t("slug")} optional={common("optional")} hint={t("slugHint")}>
            <Input
              name="slug"
              defaultValue={dialog?.slug}
              dir="ltr"
              pattern="[a-z0-9][a-z0-9\-]*"
              className="font-mono text-[13px]"
            />
          </Field>
          <DialogActions onCancel={close}>
            <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
              {common("save")}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
      {dialog?.kind === "delete" && (
        <Confirm
          open
          onClose={close}
          title={t("delete", { name: dialog.name ?? "" })}
          description={t("deleteText")}
          action={common("delete")}
          type={dialog.slug!}
          busy={remove.isPending}
          onConfirm={() => remove.mutate({ project: project.slug, environment: dialog.id! })}
        />
      )}
    </Setting>
  );
}

function Rules() {
  const t = useTranslations("projectSettings.rules");
  const common = useTranslations("common");
  const project = useProject();
  const { data } = useApi(contract.rules.list, { project: project.slug });
  const [adding, setAdding] = useState(false);
  const [environment, setEnvironment] = useState("*");
  const create = useChange(contract.rules.create, { onDone: () => setAdding(false) });
  const remove = useChange(contract.rules.delete);
  const mine = project.can("rules.manage");
  const [forbidReuse, setForbidReuse] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    create.mutate({
      project: project.slug,
      body: {
        name: f.name!,
        environments: [environment],
        names: f.names || "*",
        path: f.path || "/**",
        rule: {
          ...(f.namePattern && { namePattern: f.namePattern }),
          ...(f.valuePattern && { valuePattern: f.valuePattern }),
          ...(f.prefix && { prefix: f.prefix }),
          ...(f.minLength && { minLength: Number(f.minLength) }),
          ...(f.maxLength && { maxLength: Number(f.maxLength) }),
          ...(forbidReuse && { forbidReuse }),
        },
      },
    });
  };
  return (
    <Advanced used={!!data?.items.length}>
      <Setting
        title={t("title")}
        description={t("text")}
        footer={
          mine && (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              {t("add")}
            </Button>
          )
        }
      >
        {!!data?.items.length && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {data.items.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="font-medium">{rule.name}</span>
                <Badge>
                  <span dir="ltr">
                    {rule.environments.join(", ")} {rule.path} {rule.names}
                  </span>
                </Badge>
                {Object.entries(rule.rule).map(([key, value]) => (
                  <Badge key={key} tone="info">
                    {t(key as "prefix")}
                    {typeof value !== "boolean" && (
                      <span dir="ltr" className="font-mono">
                        {String(value)}
                      </span>
                    )}
                  </Badge>
                ))}
                {mine && (
                  <span className="ms-auto">
                    <IconButton
                      label={t("delete", { name: rule.name })}
                      icon={<Trash2 className="size-4" />}
                      onClick={() => remove.mutate({ project: project.slug, rule: rule.id })}
                    />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <Dialog open={adding} wide onClose={() => setAdding(false)} title={t("add")} description={t("addText")}>
          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
            <Field label={common("name")}>
              <Input name="name" required maxLength={100} autoFocus />
            </Field>
            <Field label={t("environment")}>
              <Select
                label={t("environment")}
                value={environment}
                onChange={setEnvironment}
                options={[
                  { value: "*", label: common("all") },
                  ...project.environments.map((e) => ({ value: e.slug, label: e.name })),
                ]}
              />
            </Field>
            <Field label={t("names")} hint={t("namesHint")}>
              <Input name="names" placeholder="*" dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <Field label={t("path")}>
              <Input name="path" placeholder="/**" dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <Field label={t("namePattern")}>
              <Input name="namePattern" placeholder="^[A-Z][A-Z0-9_]*$" dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <Field label={t("valuePattern")}>
              <Input name="valuePattern" dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <Field label={t("prefix")}>
              <Input name="prefix" placeholder="sk_live_" dir="ltr" className="font-mono text-[13px]" />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label={t("minLength")}>
                <Input name="minLength" type="number" min={0} dir="ltr" />
              </Field>
              <Field label={t("maxLength")}>
                <Input name="maxLength" type="number" min={1} dir="ltr" />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Toggle
                label={t("forbidReuse")}
                hint={t("forbidReuseHint")}
                checked={forbidReuse}
                onCheckedChange={setForbidReuse}
              />
            </div>
            <div className="sm:col-span-2">
              <DialogActions onCancel={() => setAdding(false)}>
                <Button type="submit" look="primary" busy={create.isPending}>
                  {common("add")}
                </Button>
              </DialogActions>
            </div>
          </form>
        </Dialog>
      </Setting>
    </Advanced>
  );
}

function Tags() {
  const t = useTranslations("projectSettings.tags");
  const common = useTranslations("common");
  const project = useProject();
  const { data } = useApi(contract.secrets.tags, { project: project.slug });
  const create = useChange(contract.secrets.createTag);
  const remove = useChange(contract.secrets.deleteTag);
  const mine = project.can("rules.manage");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    create.mutate(
      { project: project.slug, body: { name: String(new FormData(form).get("name")) } },
      { onSuccess: () => form.reset() },
    );
  };
  return (
    <Setting title={t("title")} description={t("text")}>
      <div className="flex flex-wrap items-center gap-2">
        {data?.items.map((tag) => (
          <span key={tag.id} className="flex h-8 items-center gap-1 rounded-lg border border-line ps-2.5">
            {tag.name}
            {mine && (
              <IconButton
                label={t("delete", { name: tag.name })}
                className="size-7"
                icon={<X className="size-3.5" />}
                onClick={() => remove.mutate({ project: project.slug, tag: tag.id })}
              />
            )}
          </span>
        ))}
        {mine && (
          <form onSubmit={submit} className="flex gap-2">
            <Input
              name="name"
              required
              maxLength={60}
              placeholder={t("new")}
              aria-label={t("new")}
              className="h-8 w-40"
            />
            <Button type="submit" size="sm" busy={create.isPending}>
              {common("add")}
            </Button>
          </form>
        )}
      </div>
    </Setting>
  );
}

function Key() {
  const t = useTranslations("projectSettings.key");
  const project = useProject();
  const [asking, setAsking] = useState(false);
  const rotate = useChange(contract.projects.rotateKey, {
    onDone: ({ version }) => {
      setAsking(false);
      say(t("done", { version }));
    },
  });
  if (!project.can("project.update")) return null;
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        <Button size="sm" onClick={() => setAsking(true)}>
          {t("rotate")}
        </Button>
      }
    >
      <Confirm
        open={asking}
        onClose={() => setAsking(false)}
        title={t("rotate")}
        description={t("confirm")}
        action={t("rotate")}
        busy={rotate.isPending}
        onConfirm={() => rotate.mutate({ project: project.slug })}
      />
    </Setting>
  );
}

function Danger() {
  const t = useTranslations("projectSettings.danger");
  const router = useRouter();
  const project = useProject();
  const [asking, setAsking] = useState(false);
  const update = useChange(contract.projects.update);
  const remove = useChange(contract.projects.delete, { onDone: () => router.replace("/") });
  if (!project.can("project.delete")) return null;
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        <Button size="sm" look="danger" disabled={project.deletionProtected} onClick={() => setAsking(true)}>
          {t("delete")}
        </Button>
      }
    >
      <Toggle
        label={t("protect")}
        hint={t("protectHint")}
        checked={project.deletionProtected}
        disabled={update.isPending}
        onCheckedChange={(deletionProtected) => update.mutate({ project: project.slug, body: { deletionProtected } })}
      />
      <Confirm
        open={asking}
        onClose={() => setAsking(false)}
        title={t("delete")}
        description={t("text")}
        action={t("delete")}
        type={project.slug}
        busy={remove.isPending}
        onConfirm={() => remove.mutate({ project: project.slug })}
      />
    </Setting>
  );
}
