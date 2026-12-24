"use client";
import { FileText, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { Finder, FinderList } from "@/components/ui/finder";
import { cn } from "@/lib/cn";
import type { Found } from "@/lib/docs/read";

const event = "hirz-docs";
const index = new Map<string, Promise<Found[]>>();
/** Letters that people write in two ways count as one, and the small marks on them do not count. */
const simple = (text: string) =>
  text
    .toLowerCase()
    .replace(/[\u064b-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replaceAll("ة", "ه")
    .replaceAll("ى", "ي");

/** Words in the title count more than words in the text, and every word has to be there. */
function search(all: Found[], text: string) {
  const words = simple(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const score = ({ title, page, text }: Found) => {
    const [head, body] = [simple(`${title} ${page}`), simple(text)];
    let sum = simple(title).startsWith(words[0]!) ? 2 : 0;
    for (const word of words) {
      if (head.includes(word)) sum += 5;
      else if (body.includes(word)) sum += 1;
      else return 0;
    }
    return sum;
  };
  return all
    .map((one) => ({ one, score: score(one) }))
    .filter(({ score }) => score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map(({ one }) => one);
}

function Contents({ close }: { close: () => void }) {
  const t = useTranslations("docs");
  const router = useRouter();
  const [text, setText] = useState("");
  const [all, setAll] = useState<Found[]>([]);
  const language = useLocale();
  useEffect(() => {
    const found = index.get(language) ?? fetch(`/docs/search/${language}`).then((answer) => answer.json());
    index.set(language, found);
    found.then(setAll, () => index.delete(language));
  }, [language]);
  const items = useMemo(
    () =>
      search(all, text).map(({ href, page, title }) => ({
        id: href,
        title,
        ...(page !== title && { hint: page }),
        icon: <FileText />,
        run: () => router.push(href as "/"),
      })),
    [all, text, router],
  );
  return (
    <FinderList
      title={t("search")}
      placeholder={t("search")}
      nothing={text.trim() ? t("nothing") : t("type")}
      sections={items.length ? [{ value: t("title"), items }] : []}
      text={text}
      onText={setText}
      close={close}
    />
  );
}
export const DocsFinder = () => <Finder event={event}>{(close) => <Contents close={close} />}</Finder>;
export function DocsSearch({ large }: { large?: boolean }) {
  const t = useTranslations("docs");
  const open = () => dispatchEvent(new Event(event));
  return (
    <>
      <button
        type="button"
        onClick={open}
        className={cn(
          "items-center gap-2 border border-line bg-surface text-muted hover:border-line-strong",
          large
            ? "flex h-12 w-full max-w-xl rounded-xl px-4 text-[15px] shadow-sm"
            : "hidden h-9 w-64 rounded-lg px-2.5 sm:flex",
        )}
      >
        <Search className="size-4" aria-hidden />
        <span className="grow text-start">{t("search")}</span>
        <kbd dir="ltr" className="font-sans text-[11px] text-faint">
          Ctrl K
        </kbd>
      </button>
      {!large && (
        <span className="sm:hidden">
          <IconButton label={t("search")} onClick={open} icon={<Search className="size-4" />} />
        </span>
      )}
    </>
  );
}
