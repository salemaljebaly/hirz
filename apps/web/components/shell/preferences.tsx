"use client";
import { Languages, Monitor, Moon, SlidersHorizontal, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { localeCookie, localeNames, locales } from "@/i18n/locales";
import { useAdvanced } from "@/lib/advanced";
import { auth } from "@/lib/auth";
import { useSession } from "@/lib/session";

const key = "hirz-theme";
const subscribe = (listener: () => void) => {
  addEventListener(key, listener);
  return () => removeEventListener(key, listener);
};
export function useTheme() {
  const theme = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key) ?? "system",
    () => "system",
  );
  return [
    theme,
    (next: string) => {
      localStorage.setItem(key, next);
      dispatchEvent(new Event(key));
    },
  ] as const;
}
export function useLanguage() {
  const router = useRouter();
  return (locale: string) => {
    // biome-ignore lint/suspicious/noDocumentCookie: the server reads it on the next render
    document.cookie = `${localeCookie}=${locale}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  };
}

/** Mails are written in the language that the dashboard was last used in. */
export function useMailLanguage() {
  const { actor } = useSession();
  const locale = useLocale();
  useEffect(() => {
    const now = `${actor.id} ${locale}`;
    // Somebody who sees the product as another person does not change that person's mails.
    if (actor.assumedBy || sessionStorage.getItem(localeCookie) === now) return;
    void auth.updateUser({ language: locale }).then(({ error }) => {
      if (!error) sessionStorage.setItem(localeCookie, now);
    });
  }, [actor.id, actor.assumedBy, locale]);
}

export function PreferenceItems() {
  const t = useTranslations("shell");
  const [theme, setTheme] = useTheme();
  const setLanguage = useLanguage();
  const locale = useLocale();
  const [advanced, setAdvanced] = useAdvanced();
  const more = useTranslations("advanced");
  const themes = [
    ["light", Sun],
    ["dark", Moon],
    ["system", Monitor],
  ] as const;
  return (
    <>
      {locales
        .filter((other) => other !== locale)
        .map((other) => (
          <MenuItem key={other} icon={<Languages />} onSelect={() => setLanguage(other)}>
            <span lang={other}>{localeNames[other]}</span>
          </MenuItem>
        ))}
      <MenuItem icon={<SlidersHorizontal />} onSelect={() => setAdvanced(!advanced)}>
        {more(advanced ? "hide" : "show")}
      </MenuItem>
      <MenuSeparator />
      {themes
        .filter(([name]) => name !== theme)
        .map(([name, Icon]) => (
          <MenuItem key={name} icon={<Icon />} onSelect={() => setTheme(name)}>
            {t(`theme.${name}`)}
          </MenuItem>
        ))}
    </>
  );
}
