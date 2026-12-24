import { type Locale, locales } from "@/i18n/locales";
import { searchIndex } from "@/lib/docs/read";

export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => locales.map((language) => ({ language }));
export async function GET(_: Request, { params }: { params: Promise<{ language: string }> }) {
  return Response.json(searchIndex((await params).language as Locale));
}
