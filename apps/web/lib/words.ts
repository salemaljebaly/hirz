"use client";
import { useTranslations } from "next-intl";

/** Built-in roles have a translation; a role somebody made has the name they gave it. */
export function useRoleName() {
  const t = useTranslations("roles.builtIn");
  return (slug: string, name?: string) => (t.has(slug as "owner") ? t(slug as "owner") : (name ?? slug));
}
function useWords(area: "actions" | "events") {
  const t = useTranslations(area);
  return (name: string) => {
    const key = name.replaceAll(".", "_") as never;
    return t.has(key) ? t(key) : name;
  };
}
/** What a role can allow. */
export const useActionName = () => useWords("actions");
/** What happened, in the audit log. */
export const useEventName = () => useWords("events");
