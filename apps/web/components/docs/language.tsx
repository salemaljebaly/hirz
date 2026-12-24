"use client";
import { Languages } from "lucide-react";
import { useLocale } from "next-intl";
import { useLanguage } from "@/components/shell/preferences";
import { Button } from "@/components/ui/button";
import { localeNames, locales } from "@/i18n/locales";

/** The same page in the other language, in one press. */
export function OtherLanguage() {
  const now = useLocale();
  const change = useLanguage();
  const other = locales.find((one) => one !== now)!;
  return (
    <Button
      look="ghost"
      size="sm"
      lang={other}
      onClick={() => change(other)}
      icon={<Languages className="size-4" aria-hidden />}
    >
      <span className="hidden sm:inline">{localeNames[other]}</span>
      <span className="sm:hidden">{other === "ar" ? "ع" : "EN"}</span>
    </Button>
  );
}
