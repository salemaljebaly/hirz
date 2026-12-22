"use client";
import { Check, Copy as CopyIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { IconButton } from "./button";

export function Copy({ value, label }: { value: string | (() => Promise<string>); label?: string }) {
  const t = useTranslations("common");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    await navigator.clipboard.writeText(typeof value === "string" ? value : await value());
    setCopied(true);
  };
  return (
    <>
      <IconButton
        label={label ?? t("copy")}
        onClick={copy}
        icon={copied ? <Check className="size-4 text-good" /> : <CopyIcon className="size-4" />}
      />
      <span role="status" className="sr-only">
        {copied ? t("copied") : ""}
      </span>
    </>
  );
}

/** Something shown once: a token, a link, a command. */
export function CopyBlock({ value, label }: { value: string; label?: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-line bg-sunken p-1.5 ps-3">
      <pre dir="ltr" className="grow overflow-x-auto py-1.5 font-mono text-[13px] whitespace-pre-wrap break-all">
        {value}
      </pre>
      <Copy value={value} {...(label && { label })} />
    </div>
  );
}
