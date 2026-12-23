"use client";
import { contract } from "@hirz/contracts";
import { ChevronRight, Folder, FolderInput, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Menu, MenuItem } from "@/components/ui/menu";
import { useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { join, usePlace } from "./place";

/** The way to this folder, and the folders inside it. */
export function FolderRow({ folders }: { folders: { id: string; path: string }[] }) {
  const t = useTranslations("secrets.folders");
  const project = useProject();
  const { environment, path, go } = usePlace();
  const [dialog, setDialog] = useState<"move" | "delete" | null>(null);
  const parts = path.split("/").filter(Boolean);
  const depth = parts.length + 1;
  const inside = folders.filter(
    (f) =>
      f.path !== "/" &&
      f.path.split("/").filter(Boolean).length === depth &&
      (path === "/" || f.path.startsWith(`${path}/`)),
  );
  const move = useChange(contract.folders.move, { onDone: () => go({ path: "/" }) });
  const remove = useChange(contract.folders.delete, { onDone: () => go({ path: "/" }) });
  if (!parts.length && !inside.length) return null;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    move.mutate({
      project: project.slug,
      body: {
        environment: environment!.slug,
        path,
        to: String(new FormData(event.currentTarget).get("to")),
      },
    });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {parts.length > 0 && (
        <nav aria-label={t("path")} className="flex items-center gap-1" dir="ltr">
          <Button look="ghost" size="sm" onClick={() => go({ path: "/" })} aria-label={t("top")}>
            /
          </Button>
          {parts.map((part, i) => {
            const here = `/${parts.slice(0, i + 1).join("/")}`;
            return (
              <Fragment key={here}>
                {i > 0 && <ChevronRight className="size-3.5 text-faint" aria-hidden />}
                <Button
                  look="ghost"
                  size="sm"
                  className={i === parts.length - 1 ? "text-ink" : ""}
                  aria-current={i === parts.length - 1 ? "page" : undefined}
                  onClick={() => go({ path: here })}
                >
                  {part}
                </Button>
              </Fragment>
            );
          })}
        </nav>
      )}
      {inside.map((folder) => (
        <Button
          key={folder.id}
          size="sm"
          icon={<Folder className="size-3.5 text-muted" />}
          onClick={() => go({ path: folder.path })}
        >
          <span dir="ltr">{folder.path.split("/").at(-1)}</span>
        </Button>
      ))}
      {parts.length > 0 && environment && project.can("folders.manage") && (
        <Menu
          align="start"
          trigger={
            <Button look="ghost" size="sm">
              {t("manage")}
            </Button>
          }
        >
          <MenuItem icon={<FolderInput />} onSelect={() => setDialog("move")}>
            {t("move")}
          </MenuItem>
          <MenuItem icon={<Trash2 />} danger onSelect={() => setDialog("delete")}>
            {t("delete")}
          </MenuItem>
        </Menu>
      )}
      <Dialog open={dialog === "move"} onClose={() => setDialog(null)} title={t("move")} description={t("moveText")}>
        <form onSubmit={submit}>
          <Field label={t("newPath")}>
            <Input
              name="to"
              defaultValue={path}
              required
              dir="ltr"
              pattern="(/[A-Za-z0-9_\-]+)+"
              className="font-mono"
            />
          </Field>
          <DialogActions onCancel={() => setDialog(null)}>
            <Button type="submit" look="primary" busy={move.isPending}>
              {t("moveAction")}
            </Button>
          </DialogActions>
        </form>
      </Dialog>
      <Confirm
        open={dialog === "delete"}
        onClose={() => setDialog(null)}
        title={t("delete")}
        description={t("deleteText")}
        action={t("delete")}
        type={path}
        busy={remove.isPending}
        onConfirm={() => remove.mutate({ project: project.slug, body: { environment: environment!.slug, path } })}
      />
    </div>
  );
}

export function NewFolder({ onClose }: { onClose: () => void }) {
  const t = useTranslations("secrets.folders");
  const common = useTranslations("common");
  const project = useProject();
  const { environment, path, go } = usePlace();
  const create = useChange(contract.folders.create);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const target = join(path, String(new FormData(event.currentTarget).get("name")));
    // In the overview a folder belongs to every environment, so the columns stay comparable.
    for (const { slug } of environment ? [environment] : project.environments)
      await create.mutateAsync({ project: project.slug, body: { environment: slug, path: target } }).catch(() => {});
    onClose();
    go({ path: target });
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title={t("new")}
      description={environment ? t("newIn", { environment: environment.name }) : t("newEverywhere")}
    >
      <form onSubmit={submit}>
        <Field label={common("name")} hint={t("nameHint")}>
          <Input name="name" required autoFocus dir="ltr" pattern="[A-Za-z0-9_\-]+" className="font-mono" />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}
