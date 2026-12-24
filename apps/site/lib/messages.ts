import ar from "../messages/ar.json";
import en from "../messages/en.json";

export type Messages = typeof en;
export type Locale = "en" | "ar";
export const messages: Record<Locale, Messages> = { en, ar };
export const home: Record<Locale, string> = { en: "/", ar: "/ar/" };
