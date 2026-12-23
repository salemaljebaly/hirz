"use client";
import { contract } from "@hirz/contracts";
import { type Format, FormatError, formatOf, type Item, parse } from "@hirz/formats";
import { FileUp, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ClipboardEvent, type DragEvent, type FormEvent, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox, Input, Textarea } from "@/components/ui/field";
import { Badge, Notice } from "@/components/ui/parts";
import { complain, say } from "@/components/ui/toast";
import { call, useChange, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useProject } from "@/lib/project";
import { usePlace } from "./place";

type Line = Item & { id: number };
let ids = 0;
const line = (item: Partial<Item> = {}): Line => ({ name: "", value: "", ...item, id: ids++ });
const fileLimit = 5_000_000;

/**
 * One form for one secret or a whole file. Pasting several lines into a name
 * fills the form, and before anything is written it says what is new and what changes.
 */
export function AddSecrets({
  onClose,
  fromFile,
  start,
}: {
  onClose: () => void;
  fromFile?: boolean;
  start?: { name: string; environment: string };
}) {
  const t = useTranslations("secrets.add");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { environment, path } = usePlace();
  const file = useRef<HTMLInputElement>(null);
  const [lines, setLines] = useState([line(start && { name: start.name })]);
  const first = start?.environment ?? environment?.slug;
  const [environments, setEnvironments] = useState(first ? [first] : project.environments.map((e) => e.slug));
  const [problem, setProblem] = useState<string>();
  const [existing, setExisting] = useState<{ environment: string; names: string[] }[]>();
  const [busy, setBusy] = useState(false);
  const write = useChange(contract.secrets.write);

  const change = (id: number, next: Partial<Item>) => {
    setExisting(undefined);
    setLines((now) => now.map((l) => (l.id === id ? { ...l, ...next } : l)));
  };
  const take = (content: string, format: Format) => {
    try {
      const items = parse(content, format);
      if (!items.length) throw new FormatError(t("nothingInFile"));
      setExisting(undefined);
      setProblem(undefined);
      setLines((now) => [
        ...now.filter((l) => (l.name || l.value) && !items.some((i) => i.name === l.name)),
        ...items.map(line),
      ]);
      return true;
    } catch (error) {
      setProblem(error instanceof FormatError ? error.message : t("nothingInFile"));
      return false;
    }
  };
  const paste = (event: ClipboardEvent) => {
    const content = event.clipboardData.getData("text");
    if (
      !/^\s*(export\s+)?[^\s=#]+\s*=/m.test(content) ||
      (!content.includes("\n") && !/^[A-Z_][A-Z0-9_]*=/.test(content))
    )
      return;
    if (take(content, "env")) event.preventDefault();
  };
  const read = async (chosen: File | undefined) => {
    if (!chosen) return;
    if (chosen.size > fileLimit) return setProblem(t("tooLarge"));
    take(await chosen.text(), formatOf(chosen.name) ?? "env");
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    void read(event.dataTransfer.files[0]);
  };

  const filled = lines.filter((l) => l.name);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!filled.length || !environments.length) return;
    setBusy(true);
    try {
      if (!existing) {
        const found = await Promise.all(
          environments.map(async (slug) => {
            const { items } = await call(contract.secrets.list, {
              project: project.slug,
              query: { environment: slug, path },
            });
            const names = new Set(items.map((i) => i.name));
            return {
              environment: slug,
              names: filled.filter((l) => names.has(l.name)).map((l) => l.name),
            };
          }),
        );
        // Something would be replaced: show it first, and write on the second press.
        if (found.some((f) => f.names.length)) return setExisting(found.filter((f) => f.names.length));
      }
      let waiting = false;
      for (const slug of environments) {
        const secrets = filled.map(({ name, value, comment }) => ({
          name,
          value,
          ...(comment && { comment }),
        }));
        for (let i = 0; i < secrets.length; i += 1000)
          waiting =
            !!(
              await write.mutateAsync({
                project: project.slug,
                body: { environment: slug, path, secrets: secrets.slice(i, i + 1000) },
              })
            ).request || waiting;
      }
      say(waiting ? t("sentForApproval") : t("added", { count: filled.length }));
      onClose();
    } catch (error) {
      if (!write.error) complain(text(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={fromFile ? t("fileTitle") : t("title")}
      description={fromFile ? t("fileText") : t("text")}
    >
      <form onSubmit={submit} className="grid gap-4" onDrop={drop} onDragOver={(event) => event.preventDefault()}>
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="grid max-h-[42vh] gap-2 overflow-y-auto p-0.5">
          {lines.map((l, i) => (
            <div key={l.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-start gap-2">
              <Input
                value={l.name}
                onValueChange={(name) => change(l.id, { name })}
                onPaste={paste}
                placeholder="DATABASE_URL"
                aria-label={common("name")}
                dir="ltr"
                spellCheck={false}
                autoCapitalize="off"
                autoFocus={i === lines.length - 1 && !fromFile}
                pattern="[^\s\/=:]+"
                title={t("nameRule")}
                className="font-mono text-[13px]"
              />
              <Textarea
                value={l.value}
                onChange={(event) => change(l.id, { value: event.target.value })}
                placeholder={t("value")}
                aria-label={t("value")}
                rows={1}
                dir="ltr"
                spellCheck={false}
                className="field-sizing-content max-h-40 min-h-9 font-mono text-[13px]"
              />
              <IconButton
                label={common("remove")}
                icon={<X className="size-4" />}
                disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((other) => other.id !== l.id))}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            look="ghost"
            icon={<Plus className="size-4" />}
            onClick={() => setLines([...lines, line()])}
          >
            {t("another")}
          </Button>
          <Button
            size="sm"
            look={fromFile ? "secondary" : "ghost"}
            icon={<FileUp className="size-4" />}
            onClick={() => file.current?.click()}
          >
            {t("chooseFile")}
          </Button>
          <input
            ref={file}
            type="file"
            hidden
            accept=".env,.json,.yaml,.yml,.csv,.txt,text/*"
            onChange={(event) => void read(event.target.files?.[0])}
          />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-[13px] font-medium">{t("where")}</legend>
          <div className="flex flex-wrap gap-2">
            {project.environments.map(({ id, slug, name }) => {
              const on = environments.includes(slug);
              return (
                <Checkbox
                  key={id}
                  label={name}
                  checked={on}
                  onCheckedChange={() => {
                    setExisting(undefined);
                    setEnvironments(on ? environments.filter((e) => e !== slug) : [...environments, slug]);
                  }}
                  className={cn("rounded-lg border px-3 py-1.5", on ? "border-strong" : "border-line-strong")}
                />
              );
            })}
          </div>
        </fieldset>
        {existing && (
          <Notice tone="warn">
            <div className="grid gap-1.5">
              <span className="font-medium">{t("replaces")}</span>
              {existing.map((e) => (
                <div key={e.environment} className="flex flex-wrap items-center gap-1">
                  <Badge>
                    <span dir="ltr">{e.environment}</span>
                  </Badge>
                  <span dir="ltr" className="font-mono text-[12px] break-all">
                    {e.names.slice(0, 12).join(", ")}
                    {e.names.length > 12 && ` +${e.names.length - 12}`}
                  </span>
                </div>
              ))}
            </div>
          </Notice>
        )}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={busy} disabled={!filled.length || !environments.length}>
            {existing ? t("replace") : t("action", { count: filled.length })}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}
