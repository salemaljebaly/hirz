import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { type Locale, messages } from "@/lib/messages";

export const metadataOf = (locale: Locale): Metadata => ({ ...messages[locale].meta });
export const viewport: Viewport = { themeColor: "#b93a0a" };

/** Each language is a page of its own, so a search engine finds both and nothing has to be guessed. */
export const Document = ({ locale, children }: { locale: Locale; children: ReactNode }) => (
  <html lang={locale} dir={locale === "ar" ? "rtl" : "ltr"} className={`${GeistSans.variable} ${GeistMono.variable}`}>
    <body>{children}</body>
  </html>
);
