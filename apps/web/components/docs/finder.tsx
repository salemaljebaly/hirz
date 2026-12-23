"use client";
import { FileText, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { IconButton } from "@/components/ui/button";
import { Finder, FinderList } from "@/components/ui/finder";
import type { Found } from "@/lib/docs/read";

const event = "hirz-docs";
let index: Promise<Found[]> | undefined;

/** Words in the title count more than words in the text, and every word has to be there. */
function search(all: Found[], text: string) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const score = ({ title, page, text }: Found) => {
    const [head, body] = [`${title} ${page}`.toLowerCase(), text.toLowerCase()];
    let sum = title.toLowerCase().startsWith(words[0]!) ? 2 : 0;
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
  useEffect(() => {
    index ??= fetch("/docs/search.json").then((answer) => answer.json());
    index.then(setAll, () => {
      index = undefined;
    });
  }, []);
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
export function DocsSearch() {
  const t = useTranslations("docs");
  const open = () => dispatchEvent(new Event(event));
  return (
    <>
      <button
        type="button"
        onClick={open}
        className="hidden h-9 w-64 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-muted hover:border-line-strong sm:flex"
      >
        <Search className="size-4" aria-hidden />
        <span className="grow text-start">{t("search")}</span>
        <kbd dir="ltr" className="font-sans text-[11px] text-faint">
          Ctrl K
        </kbd>
      </button>
      <span className="sm:hidden">
        <IconButton label={t("search")} onClick={open} icon={<Search className="size-4" />} />
      </span>
    </>
  );
}
