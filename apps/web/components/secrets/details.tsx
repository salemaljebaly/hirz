"use client";
import { contract, largestFile } from "@hirz/contracts";
import { Download, Eye, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { FileDrop, FileName } from "@/components/ui/file";
import { Badge, Notice, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";
import { complain, say } from "@/components/ui/toast";
import { Advanced } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { type GivenFile, readFile, saveHeld } from "@/lib/files";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import type { SecretRow } from "./environment-table";

const tabs = ["settings", "versions", "personal"] as const;

/** Everything about one secret that is not its value: words, tags, reminder, older versions, and your own value. */
export function SecretDetails({ row, onClose }: { row: SecretRow; onClose: () => void }) {
  const t = useTranslations("secrets.details");
  const [tab, setTab] = useState<(typeof tabs)[number]>("settings");
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={
        <span dir="ltr" className="font-mono">
          {row.name}
        </span>
      }
      description={
        <span dir="ltr">
          {row.environment}
          {row.path === "/" ? "" : row.path}
        </span>
      }
    >
      <div className="mb-4">
        <Tabs
          label={t("open")}
          value={tab}
          onChange={setTab}
          tabs={tabs.map((value) => ({ value, title: t(value) }))}
        />
      </div>
      {tab === "settings" ? (
        <Settings row={row} onClose={onClose} />
      ) : tab === "versions" ? (
        <Versions row={row} />
      ) : (
        <Personal row={row} onClose={onClose} />
      )}
    </Drawer>
  );
}

/** A list does not bring the words of a secret, so they are read before the form is shown. */
function Settings({ row, onClose }: { row: SecretRow; onClose: () => void }) {
  const project = useProject();
  const text = useErrorText();
  const { data, error } = useApi(contract.secrets.get, {
    project: project.slug,
    name: row.name,
    query: { environment: row.environment, path: row.path, personal: row.personal, resolve: !!row.from },
  });
  if (error) return <Notice tone="bad">{text(error)}</Notice>;
  if (!data) return <Skeleton className="h-64" />;
  return <SettingsForm row={data} onClose={onClose} />;
}

function SettingsForm({ row, onClose }: { row: SecretRow; onClose: () => void }) {
  const t = useTranslations("secrets.details");
  const common = useTranslations("common");
  const project = useProject();
  const { data: tags } = useApi(contract.secrets.tags, { project: project.slug });
  const [chosen, setChosen] = useState(row.tags);
  const [every, setEvery] = useState(row.reminder?.everyDays.toString() ?? "0");
  const write = useChange(contract.secrets.write, {
    onDone: () => {
      say(common("saved"));
      onClose();
    },
  });
  const mine = !row.from && !row.personal && project.can("secrets.write");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    // A field that is not on the screen is left as it is.
    const metadata = Object.fromEntries(
      (form.metadata ?? "")
        .split("\n")
        .map((line) => line.split("="))
        .filter(([k]) => k?.trim())
        .map(([k, ...v]) => [k!.trim(), v.join("=").trim()]),
    );
    write.mutate({
      project: project.slug,
      body: {
        environment: row.environment,
        path: row.path,
        secrets: [
          {
            name: row.name,
            version: row.version,
            ...(form.comment !== undefined && { comment: form.comment }),
            tags: chosen,
            ...(form.metadata !== undefined && { metadata }),
            ...(form.name && form.name !== row.name && { newName: form.name }),
            reminder: every === "0" ? null : { everyDays: Number(every), ...(form.note && { note: form.note }) },
          },
        ],
      },
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!mine && <Notice>{row.from ? t("imported") : t("readOnly")}</Notice>}
      <fieldset disabled={!mine} className="grid gap-4">
        <Field label={common("name")}>
          <Input name="name" defaultValue={row.name} dir="ltr" className="font-mono" pattern="[^\s\/=:]+" required />
        </Field>
        {row.comment !== null && (
          <Field label={t("comment")} hint={t("commentHint")}>
            <Textarea name="comment" defaultValue={row.comment} maxLength={5000} />
          </Field>
        )}
        <div className="grid gap-1.5">
          <span className="text-[13px] font-medium">{t("tags")}</span>
          {tags?.items.length ? (
            <div className="flex flex-wrap gap-1.5">
              {tags.items.map(({ id, name }) => {
                const on = chosen.includes(name);
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setChosen(on ? chosen.filter((n) => n !== name) : [...chosen, name])}
                    className={cn(
                      "rounded-md border px-2 py-0.5 text-[13px]",
                      on ? "border-brand bg-brand-soft text-brand" : "border-line-strong text-muted",
                    )}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-[13px] text-muted">{t("noTags")}</p>
          )}
        </div>
        <div className="fields">
          <Field label={t("reminder")} hint={t("reminderHint")}>
            <Select
              label={t("reminder")}
              disabled={!mine}
              value={every}
              onChange={setEvery}
              options={[...new Set(["0", "30", "60", "90", "180", "365", every])].map((days) => ({
                value: days,
                label: days === "0" ? common("never") : t("everyDays", { days: Number(days) }),
              }))}
            />
          </Field>
          {every !== "0" && (
            <Field label={t("note")} optional={common("optional")}>
              <Input name="note" defaultValue={row.reminder?.note} maxLength={300} />
            </Field>
          )}
        </div>
        {row.metadata && (
          <Advanced used={!!Object.keys(row.metadata).length}>
            <Field label={t("metadata")} hint={t("metadataHint")}>
              <Textarea
                name="metadata"
                dir="ltr"
                className="font-mono text-[13px]"
                defaultValue={Object.entries(row.metadata)
                  .map(([k, v]) => `${k}=${v}`)
                  .join("\n")}
              />
            </Field>
          </Advanced>
        )}
      </fieldset>
      <DialogActions onCancel={onClose}>
        {mine && (
          <Button type="submit" look="primary" busy={write.isPending}>
            {common("save")}
          </Button>
        )}
      </DialogActions>
    </form>
  );
}

function Versions({ row }: { row: SecretRow }) {
  const t = useTranslations("secrets.details");
  const project = useProject();
  const { full } = useDates();
  const [reveal, setReveal] = useState(false);
  const { data } = useApi(
    contract.secrets.versions,
    {
      project: project.slug,
      name: row.name,
      query: { environment: row.environment, path: row.path, reveal, personal: row.personal },
    },
    { keep: true },
  );
  const restore = useChange(contract.secrets.restore, { onDone: () => say(t("restored")) });
  if (!data) return <Skeleton className="h-32" />;
  return (
    <div className="grid gap-3">
      {!reveal && (
        <Button
          size="sm"
          className="justify-self-start"
          icon={<Eye className="size-4" />}
          onClick={() => setReveal(true)}
        >
          {t("showValues")}
        </Button>
      )}
      <ol className="grid gap-2">
        {data.items.map((version) => (
          <li key={version.version} className="grid gap-2 rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{t("version", { version: version.version })}</span>
              {version.current && <Badge tone="good">{t("current")}</Badge>}
              <span className="text-[13px] text-muted">
                {version.actor} · <time dateTime={version.createdAt}>{full(version.createdAt)}</time>
              </span>
              {!version.current && !row.from && !row.personal && project.can("secrets.write") && (
                <Button
                  size="sm"
                  look="ghost"
                  className="ms-auto"
                  icon={<RotateCcw className="size-3.5" />}
                  busy={restore.isPending}
                  onClick={() =>
                    restore.mutate({
                      project: project.slug,
                      name: row.name,
                      body: {
                        environment: row.environment,
                        path: row.path,
                        version: version.version,
                      },
                    })
                  }
                >
                  {t("restore")}
                </Button>
              )}
            </div>
            {version.file && (
              <div className="flex items-center gap-2">
                <FileName file={version.file} />
                {reveal && version.value && (
                  <Button
                    size="sm"
                    look="ghost"
                    icon={<Download className="size-3.5" />}
                    onClick={() => saveHeld(version.file!.name, version.value!)}
                  >
                    {t("download")}
                  </Button>
                )}
              </div>
            )}
            {reveal && !version.file && (
              <pre
                dir="ltr"
                className="max-h-32 overflow-auto rounded-md bg-sunken p-2 font-mono text-[13px] whitespace-pre-wrap break-all"
              >
                {version.value || " "}
              </pre>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Personal({ row, onClose }: { row: SecretRow; onClose: () => void }) {
  const t = useTranslations("secrets.details");
  const common = useTranslations("common");
  const project = useProject();
  const onDone = () => {
    say(common("saved"));
    onClose();
  };
  const write = useChange(contract.secrets.write, { onDone });
  const remove = useChange(contract.secrets.delete, { onDone });
  const [file, setFile] = useState<GivenFile>();
  const at = { environment: row.environment, path: row.path, personal: true };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    write.mutate({
      project: project.slug,
      body: {
        ...at,
        secrets: [
          file
            ? { name: row.name, value: file.data, file: { name: file.name } }
            : { name: row.name, value: String(new FormData(event.currentTarget).get("value")) },
        ],
      },
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <p className="text-muted">{t("personalText")}</p>
      {row.file ? (
        <FileDrop
          onFiles={async ([chosen]) =>
            chosen!.size > largestFile ? complain(t("tooLarge")) : setFile(await readFile(chosen!))
          }
        >
          {file ? <FileName file={file} /> : t("personalFile")}
        </FileDrop>
      ) : (
        <Field label={t("personalValue")}>
          <Textarea name="value" dir="ltr" spellCheck={false} className="font-mono text-[13px]" />
        </Field>
      )}
      <DialogActions onCancel={onClose}>
        {row.personal && (
          <Button
            look="danger"
            busy={remove.isPending}
            onClick={() => remove.mutate({ project: project.slug, body: { ...at, names: [row.name] } })}
          >
            {t("personalRemove")}
          </Button>
        )}
        <Button type="submit" look="primary" busy={write.isPending} disabled={!!row.file && !file}>
          {common("save")}
        </Button>
      </DialogActions>
    </form>
  );
}
