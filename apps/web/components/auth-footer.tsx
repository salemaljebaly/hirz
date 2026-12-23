"use client";
import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { PreferenceItems } from "./shell/preferences";
import { Button, buttonStyle } from "./ui/button";
import { Menu } from "./ui/menu";

export function AuthFooter() {
  const t = useTranslations("auth");
  const docs = useTranslations("docs");
  return (
    <footer className="flex items-center gap-1 py-5">
      <Menu
        align="start"
        trigger={
          <Button look="ghost" size="sm" icon={<SlidersHorizontal className="size-4" />}>
            {t("preferences")}
          </Button>
        }
      >
        <PreferenceItems />
      </Menu>
      <Link href={"/docs" as "/"} className={buttonStyle("ghost", "sm")}>
        {docs("title")}
      </Link>
    </footer>
  );
}
