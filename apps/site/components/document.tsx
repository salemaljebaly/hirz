import "@fontsource-variable/instrument-sans/wght.css";
import "@fontsource-variable/readex-pro/wght.css";
import { GeistMono } from "geist/font/mono";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { type Locale, messages } from "@/lib/messages";

export const metadataOf = (locale: Locale): Metadata => ({ ...messages[locale].meta });
export const viewport: Viewport = { themeColor: "#b93a0a" };

/** Each language is a page of its own, so a search engine finds both and nothing has to be guessed. */
export const Document = ({ locale, children }: { locale: Locale; children: ReactNode }) => (
  <html lang={locale} dir={locale === "ar" ? "rtl" : "ltr"} className={GeistMono.variable}>
    <body>{children}</body>
  </html>
);
