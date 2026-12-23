"use client";
import { contract, repositoryKinds } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { WithConnection } from "@/components/connections/with-connection";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { Badge, Notice, Skeleton } from "@/components/ui/parts";
import { SearchBox } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

/** So many can be added at once. */
const most = 100;

export function AddRepositories({ onClose }: { onClose: () => void }) {
  const t = useTranslations("leaks");
  return (
    <Drawer open onClose={onClose} title={t("add")} description={t("addText")}>
      <WithConnection title="GitHub, GitLab, Bitbucket" needed={repositoryKinds}>
        {({ connection, field, another }) => (
          <Choices key={connection} connection={connection} onClose={onClose}>
            {field}
            {another}
          </Choices>
        )}
      </WithConnection>
    </Drawer>
  );
}

function Choices({ connection, onClose, children }: { connection: string; onClose: () => void; children: ReactNode }) {
  const t = useTranslations("leaks");
  const text = useErrorText();
  const project = useProject();
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const { data, error } = useApi(contract.repositories.choices, { project: project.slug, query: { connection } });
  const add = useChange(contract.repositories.add, {
    quiet: true,
    onDone: () => {
      say(t("added"));
      onClose();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate({ project: project.slug, body: { connection, repositories: [...chosen] } });
  };
  const wanted = search.trim().toLowerCase();
  const fitting = data?.items.filter(({ name }) => name.toLowerCase().includes(wanted)) ?? [];
  const free = fitting.filter(({ watched }) => !watched).slice(0, most);
  const everything = free.length > 0 && free.every(({ name }) => chosen.has(name));
  const toggle = (names: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const name of names) on ? next.add(name) : next.delete(name);
    setChosen(next);
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      {children}
      {!!(error ?? add.error) && <Notice tone="bad">{text(error ?? add.error)}</Notice>}
      {!data && !error && <Skeleton className="h-40 rounded-lg" />}
      {data?.items.length === 0 && <p className="text-muted">{t("noneThere")}</p>}
      {!!data?.items.length && (
        <div className="grid gap-2">
          <SearchBox value={search} onChange={setSearch} label={t("searchRepositories")} />
          <div className="max-h-64 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {free.length > 1 && (
              <div className="px-3 py-2">
                <Checkbox
                  label={<span className="font-medium">{t("all")}</span>}
                  checked={everything}
                  onCheckedChange={(on) =>
                    toggle(
                      free.map(({ name }) => name),
                      on,
                    )
                  }
                />
              </div>
            )}
            {fitting.map(({ name, watched }) => (
              <div key={name} className="flex items-center justify-between gap-3 px-3 py-2">
                <Checkbox
                  label={<bdi className="break-all">{name}</bdi>}
                  checked={watched || chosen.has(name)}
                  disabled={watched}
                  onCheckedChange={(on) => toggle([name], on)}
                />
                {watched && <Badge>{t("already")}</Badge>}
              </div>
            ))}
            {fitting.length === 0 && <p className="px-3 py-2 text-muted">{t("nothingFits")}</p>}
          </div>
        </div>
      )}
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={add.isPending} disabled={chosen.size === 0 || chosen.size > most}>
          {t("start", { count: chosen.size })}
        </Button>
      </DialogActions>
    </form>
  );
}
