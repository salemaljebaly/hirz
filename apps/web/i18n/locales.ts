export const locales = ["en", "ar"] as const;
export type Locale = (typeof locales)[number];
export const localeNames: Record<Locale, string> = { en: "English", ar: "العربية" };
export const localeCookie = "hirz-language";
export const directionOf = (locale: string) => (locale === "ar" ? "rtl" : "ltr");
