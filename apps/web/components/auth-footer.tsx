"use client";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { PreferenceItems } from "./shell/preferences";
import { Button } from "./ui/button";
import { Menu } from "./ui/menu";

export function AuthFooter() {
  const t = useTranslations("auth");
  return (
    <footer className="py-5">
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
    </footer>
  );
}
