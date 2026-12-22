"use client";
import { formatOf, skippedFolders } from "@hirz/formats";
import { FileUp, FolderUp, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type DragEvent, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/parts";

export type ChosenFile = { path: string; content: string };
const [most, largest] = [1000, 1_000_000];

/** `shop/api/.env` of a chosen folder `shop` is `api/.env`: the folder itself stands for the project. */
const placeOf = (file: File) => file.webkitRelativePath.split("/").slice(1).join("/") || file.name;
const wanted = (path: string) => {
  const folders = path.split("/");
  const name = folders.pop()!;
  return formatOf(name) === "env" && !folders.some((folder) => skippedFolders.test(folder));
};

/** Files are read here and only those that hold secrets leave the browser. */
export function FileChoice({
  files,
  onChange,
}: {
  files: ChosenFile[];
  onChange: (files: ChosenFile[], folder?: string) => void;
}) {
  const t = useTranslations("migrate.files");
  const common = useTranslations("common");
  const [problem, setProblem] = useState<string>();
  const one = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const take = async (list: FileList | null) => {
    const chosen = [...(list ?? [])].filter((file) => wanted(placeOf(file)));
    setProblem(undefined);
    if (!chosen.length) return list?.length && setProblem(t("none"));
    if (chosen.length > most || chosen.some(({ size }) => size > largest)) return setProblem(t("tooMuch"));
    const read = await Promise.all(chosen.map(async (file) => ({ path: placeOf(file), content: await file.text() })));
    const paths = new Set(read.map(({ path }) => path));
    onChange(
      [...files.filter(({ path }) => !paths.has(path)), ...read].sort((a, b) => a.path.localeCompare(b.path)),
      chosen[0]!.webkitRelativePath.split("/")[0],
    );
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    void take(event.dataTransfer.files);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside do the same without a mouse
    <div
      onDrop={drop}
      onDragOver={(event) => event.preventDefault()}
      className="grid gap-3 rounded-xl border border-dashed border-line-strong p-4"
    >
      <p className="text-muted">{t("text")}</p>
      <div className="flex flex-wrap gap-2">
        <Button icon={<FolderUp className="size-4" />} onClick={() => folder.current?.click()}>
          {t("folder")}
        </Button>
        <Button icon={<FileUp className="size-4" />} onClick={() => one.current?.click()}>
          {t("files")}
        </Button>
      </div>
      <input ref={one} type="file" hidden multiple onChange={(event) => void take(event.target.files)} />
      <input
        ref={folder}
        type="file"
        hidden
        {...{ webkitdirectory: "" }}
        onChange={(event) => void take(event.target.files)}
      />
      {problem && <Notice tone="bad">{problem}</Notice>}
      {files.length > 0 && (
        <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface">
          {files.map(({ path }) => (
            <li key={path} className="flex items-center gap-2 px-3 py-1">
              <span dir="ltr" className="grow truncate text-start font-mono text-[13px]">
                {path}
              </span>
              <IconButton
                label={t("leaveOut", { name: path })}
                icon={<X className="size-4" />}
                onClick={() => onChange(files.filter((file) => file.path !== path))}
              />
            </li>
          ))}
        </ul>
      )}
      <span role="status" className="sr-only">
        {files.length ? `${common("done")} ${files.length}` : ""}
      </span>
    </div>
  );
}
