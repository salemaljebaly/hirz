"use client";
import { FileCode2, Terminal } from "lucide-react";
import { useTranslations } from "next-intl";
import { Copy } from "@/components/ui/copy";
import { cn } from "@/lib/cn";
import { fill } from "@/lib/docs/fill";
import { useMine } from "./setup";

const marks =
  /(^|\s)((?:#|\/\/) .*$)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\$\{?\w+\}?|\{\{.*?\}\}|<[^<>\n]{2,40}>)/gm;

/** Notes are quiet, texts and things to fill in stand out. That is all the colour a short sample needs. */
function* coloured(text: string) {
  let at = 0;
  for (const found of text.matchAll(marks)) {
    const [all, space = "", note, words] = found;
    const from = found.index + (note ? space.length : 0);
    if (from > at) yield text.slice(at, from);
    const look = note ? "text-muted" : words ? "text-good" : "text-brand";
    yield (
      <span key={from} className={look}>
        {text.slice(from, found.index + all.length)}
      </span>
    );
    at = found.index + all.length;
  }
  yield text.slice(at);
}

const names: Record<string, string> = {
  powershell: "PowerShell",
  js: "JavaScript",
  ts: "TypeScript",
  hcl: "HCL",
  yaml: "YAML",
  json: "JSON",
  jsonc: "JSON",
  dockerfile: "Dockerfile",
  csharp: "C#",
  php: "PHP",
  text: "",
};
const nameOf = (language: string) => names[language] ?? `${language.slice(0, 1).toUpperCase()}${language.slice(1)}`;

/** A command or a file, with the reader's own server in it, and a button to copy it. */
export function Sample({ text: written, language }: { text: string; language: string }) {
  const t = useTranslations("docs");
  const text = fill(written, useMine());
  // A sample that begins with the name of a file is that file.
  const file = text.match(/^(?:#|\/\/) (\S*[./]\S+)$/m)?.[0];
  const isFile = !!file && text.startsWith(file);
  const Icon = isFile || language !== "sh" ? FileCode2 : Terminal;
  return (
    <div dir="ltr" className="overflow-hidden rounded-xl border border-line bg-sunken">
      <div className="flex h-9 items-center gap-2 border-b border-line ps-4 pe-1 text-[12px] text-muted">
        <Icon className="size-3.5" aria-hidden />
        <span className={cn("grow truncate", isFile && "font-mono")}>
          {isFile ? file.replace(/^(#|\/\/) /, "") : language === "sh" ? t("terminal") : nameOf(language)}
        </span>
        <Copy value={text} />
      </div>
      <pre
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long line scrolls, and a keyboard has to reach it
        tabIndex={0}
        data-language={language}
        className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed"
      >
        <code>{[...coloured(text)]}</code>
      </pre>
    </div>
  );
}
