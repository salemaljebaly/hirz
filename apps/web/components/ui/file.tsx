"use client";
import { FileKey2, FileUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { type DragEvent, type ReactNode, useRef } from "react";
import { cn } from "@/lib/cn";
import { useNumbers } from "@/lib/format";
import { Button } from "./button";

/** A secret that is a file: what it is called and how large it is, never what is in it. */
export function FileName({ file, className }: { file: { name: string; size: number }; className?: string }) {
  const { size } = useNumbers();
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <FileKey2 className="size-4 shrink-0 text-muted" aria-hidden />
      <span dir="ltr" className="truncate font-mono text-[13px]">
        {file.name}
      </span>
      <span className="text-[13px] whitespace-nowrap text-muted">{size(file.size)}</span>
    </span>
  );
}

/** Takes files from a click and from a drop. What happens with them is for whoever asks. */
export function FileDrop({
  children,
  onFiles,
  accept,
  multiple,
}: {
  children: ReactNode;
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
}) {
  const t = useTranslations("files");
  const input = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => list?.length && onFiles(multiple ? [...list] : [list[0]!]);
  const drop = (event: DragEvent) => {
    event.preventDefault();
    // A form around it may take drops too, and one of them is enough.
    event.stopPropagation();
    take(event.dataTransfer.files);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the button inside does the same without a mouse
    <div
      onDrop={drop}
      onDragOver={(event) => event.preventDefault()}
      className="grid justify-items-center gap-3 rounded-xl border border-dashed border-line-strong px-4 py-6 text-center"
    >
      <div className="max-w-md text-muted">{children}</div>
      <Button icon={<FileUp className="size-4" />} onClick={() => input.current?.click()}>
        {t(multiple ? "chooseSome" : "choose")}
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(event) => {
          take(event.target.files);
          // The same file can be chosen again after a mistake.
          event.target.value = "";
        }}
      />
    </div>
  );
}
