import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { type Locale, localeCookie, locales } from "./locales";

const known = (value: string | undefined): value is Locale => locales.includes(value as Locale);

/** The choice of the person, or else the language of their browser. */
export default getRequestConfig(async () => {
  const chosen = (await cookies()).get(localeCookie)?.value;
  const preferred = (await headers())
    .get("accept-language")
    ?.split(",")
    .map((part) => part.trim().slice(0, 2))
    .find(known);
  const locale: Locale = known(chosen) ? chosen : (preferred ?? "en");
  return { locale, messages: (await import(`../messages/${locale}.json`)).default };
});
