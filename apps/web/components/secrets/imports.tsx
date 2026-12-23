"use client";
import { contract } from "@hirz/contracts";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { usePlace } from "./place";

/** Folders whose secrets also appear here. The order decides who wins. */
export function Imports({ onClose }: { onClose: () => void }) {
  const t = useTranslations("secrets.imports");
  const common = useTranslations("common");
  const project = useProject();
  const place = usePlace();
  const [target, setTarget] = useState(place.environment?.slug ?? project.environments[0]?.slug ?? "");
  const { data } = useApi(contract.folders.imports, {
    project: project.slug,
    query: { environment: target, path: place.path },
  });
  const [list, setList] = useState<{ environment: string; path: string }[]>();
  useEffect(() => setList(data?.items.map(({ environment, path }) => ({ environment, path }))), [data]);
  const save = useChange(contract.folders.setImports, {
    onDone: () => {
      say(common("saved"));
      onClose();
    },
  });
  const options = project.environments.map((e) => ({ value: e.slug, label: e.name }));
  const swap = (i: number, j: number) =>
    setList((now) => now!.map((item, n) => (n === i ? now![j]! : n === j ? now![i]! : item)));
  return (
    <Drawer open wide onClose={onClose} title={t("title")} description={t("text")}>
      <div className="grid gap-4">
        <div className="flex items-center gap-3">
          <span>{t("into")}</span>
          <Select
            label={t("into")}
            className="w-48"
            value={target}
            onChange={(next) => {
              setList(undefined);
              setTarget(next);
            }}
            options={options}
          />
        </div>
        {!list ? (
          <Skeleton className="h-24" />
        ) : (
          <div className="grid gap-2">
            {list.length === 0 && (
              <p className="rounded-lg border border-dashed border-line-strong p-5 text-center text-muted">
                {t("none")}
              </p>
            )}
            {list.map((item, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the position is the identity here
              <div key={i} className="grid grid-cols-[1.5rem_minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-2">
                <span className="text-center text-muted">{i + 1}</span>
                <Select
                  label={t("environment")}
                  value={item.environment}
                  onChange={(environment) =>
                    setList(list.map((other, n) => (n === i ? { ...other, environment } : other)))
                  }
                  options={options}
                />
                <Input
                  value={item.path}
                  onValueChange={(path) => setList(list.map((other, n) => (n === i ? { ...other, path } : other)))}
                  aria-label={t("path")}
                  dir="ltr"
                  className="font-mono text-[13px]"
                />
                <div className="flex">
                  <IconButton
                    label={t("up")}
                    disabled={i === 0}
                    icon={<ArrowUp className="size-4" />}
                    onClick={() => swap(i, i - 1)}
                  />
                  <IconButton
                    label={t("down")}
                    disabled={i === list.length - 1}
                    icon={<ArrowDown className="size-4" />}
                    onClick={() => swap(i, i + 1)}
                  />
                  <IconButton
                    label={common("remove")}
                    icon={<X className="size-4" />}
                    onClick={() => setList(list.filter((_, n) => n !== i))}
                  />
                </div>
              </div>
            ))}
            <Button
              size="sm"
              look="ghost"
              className="justify-self-start"
              icon={<Plus className="size-4" />}
              onClick={() => setList([...list, { environment: target, path: "/" }])}
            >
              {t("add")}
            </Button>
          </div>
        )}
      </div>
      <DialogActions onCancel={onClose}>
        <Button
          look="primary"
          busy={save.isPending}
          disabled={!list}
          onClick={() =>
            save.mutate({
              project: project.slug,
              body: { environment: target, path: place.path, imports: list! },
            })
          }
        >
          {common("save")}
        </Button>
      </DialogActions>
    </Drawer>
  );
}
