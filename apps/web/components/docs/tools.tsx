"use client";
import { Bot, Check, FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button, buttonStyle } from "@/components/ui/button";

/** The page as text: to paste into an AI tool, or to open. */
export function PageTools({ href }: { href: string }) {
  const t = useTranslations("docs");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    await navigator.clipboard.writeText(await fetch(href).then((answer) => answer.text()));
    setCopied(true);
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        size="sm"
        onClick={copy}
        icon={copied ? <Check className="size-4 text-good" aria-hidden /> : <Bot className="size-4" aria-hidden />}
      >
        {copied ? t("copied") : t("copyForAi")}
      </Button>
      <a href={href} className={buttonStyle("ghost", "sm")}>
        <FileText className="size-4" aria-hidden />
        {t("asText")}
      </a>
    </div>
  );
}
