"use client";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import { contract } from "@hirz/contracts";
import {
  Boxes,
  CornerDownLeft,
  KeyRound,
  Languages,
  Moon,
  Plus,
  Search,
  ServerCog,
  Sun,
  UserRound,
} from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useDeferredValue, useEffect, useMemo, useState } from "react";
import { localeNames, locales } from "@/i18n/locales";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { usePagesOf } from "./navigation";
import { useLanguage, useTheme } from "./preferences";

const event = "hirz-palette";
export const openPalette = () => dispatchEvent(new Event(event));

type Entry = {
  id: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  words?: string;
  run: () => void;
};
type Section = { value: string; items: Entry[] };

/** Every page, project, secret and common action, from the keyboard. */
export function Palette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const keys = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      setOpen((now) => !now);
    };
    addEventListener(event, show);
    addEventListener("keydown", keys);
    return () => {
      removeEventListener(event, show);
      removeEventListener("keydown", keys);
    };
  }, []);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Popup className="popup fixed start-1/2 top-[12vh] z-40 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-2xl rtl:translate-x-1/2">
          <Contents close={() => setOpen(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Contents({ close }: { close: () => void }) {
  const t = useTranslations("palette");
  const nav = useTranslations("nav");
  const router = useRouter();
  const { can, administrator } = useSession();
  const { project: slug } = useParams<{ project?: string }>();
  const [text, setText] = useState("");
  const wanted = text.trim();
  const asked = useDeferredValue(wanted);
  const { data: projects } = useApi(contract.projects.list);
  const { data: project } = useApi(contract.projects.get, { project: slug ?? "" }, { enabled: !!slug });
  const { data: found } = useApi(
    contract.secrets.search,
    { project: slug ?? "", body: { name: asked, limit: 8 } },
    { enabled: !!slug && asked.length > 1, keep: true },
  );
  const organizationPages = usePagesOf();
  const projectPages = usePagesOf(project);
  const [theme, setTheme] = useTheme();
  const setLanguage = useLanguage();
  const locale = useLocale();

  const sections = useMemo<Section[]>(() => {
    const go = (href: string) => () => router.push(href as "/");
    const matches = (entry: Entry) =>
      `${entry.title} ${entry.words ?? ""} ${entry.hint ?? ""}`.toLowerCase().includes(wanted.toLowerCase());
    const page = ({
      key,
      title,
      href,
      icon: Icon,
    }: (typeof organizationPages | typeof projectPages)[number]): Entry => ({
      id: href,
      title,
      icon: <Icon />,
      words: key,
      run: go(href),
    });
    const list: Section[] = [
      {
        value: t("secrets"),
        items: (wanted.length > 1 ? (found?.items ?? []) : [])
          .filter((s) => s.name.toLowerCase().includes(wanted.toLowerCase()))
          .map((s) => ({
            id: s.id,
            title: s.name,
            hint: `${s.environment}${s.path === "/" ? "" : ` ${s.path}`}`,
            icon: <KeyRound />,
            run: go(
              `/projects/${slug}?environment=${s.environment}&path=${encodeURIComponent(s.path)}&find=${encodeURIComponent(s.name)}`,
            ),
          })),
      },
      { value: project?.name ?? "", items: slug ? projectPages.map(page).filter(matches) : [] },
      {
        value: nav("projects"),
        items: (projects?.items ?? [])
          .filter((p) => p.slug !== slug)
          .map((p) => ({
            id: p.id,
            title: p.name,
            hint: p.slug,
            icon: <Boxes />,
            run: go(`/projects/${p.slug}`),
          }))
          .filter(matches)
          .slice(0, 8),
      },
      {
        value: t("pages"),
        items: [
          ...organizationPages.map(page),
          {
            id: "account",
            title: t("account"),
            words: "account profile",
            icon: <UserRound />,
            run: go("/account"),
          },
          ...(administrator
            ? [
                {
                  id: "server",
                  title: t("server"),
                  words: "server administration",
                  icon: <ServerCog />,
                  run: go("/server"),
                },
              ]
            : []),
        ].filter(matches),
      },
      {
        value: t("actions"),
        items: [
          ...(can("projects.create")
            ? [
                {
                  id: "new-project",
                  title: t("newProject"),
                  words: "create add project",
                  icon: <Plus />,
                  run: go("/?new=1"),
                },
              ]
            : []),
          theme === "dark"
            ? {
                id: "light",
                title: t("light"),
                words: "theme light",
                icon: <Sun />,
                run: () => setTheme("light"),
              }
            : {
                id: "dark",
                title: t("dark"),
                words: "theme dark night",
                icon: <Moon />,
                run: () => setTheme("dark"),
              },
          ...locales
            .filter((other) => other !== locale)
            .map((other) => ({
              id: other,
              title: localeNames[other],
              words: "language english arabic",
              icon: <Languages />,
              run: () => setLanguage(other),
            })),
        ].filter(matches),
      },
    ];
    return list.filter((section) => section.items.length);
  }, [
    wanted,
    found,
    project,
    projects,
    slug,
    theme,
    locale,
    t,
    nav,
    router,
    can,
    organizationPages,
    projectPages,
    setTheme,
    setLanguage,
    administrator,
  ]);

  return (
    <Autocomplete.Root
      items={sections}
      open
      inline
      autoHighlight="always"
      keepHighlight
      filter={null}
      value={text}
      onValueChange={setText}
      itemToStringValue={(item: Entry) => item.title}
    >
      <Dialog.Title className="sr-only">{t("title")}</Dialog.Title>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 text-faint" aria-hidden />
        <Autocomplete.Input
          aria-label={t("title")}
          placeholder={slug ? t("placeholderProject") : t("placeholder")}
          className="h-12 grow bg-transparent text-[15px] outline-none placeholder:text-faint"
        />
      </div>
      <Autocomplete.Empty className="px-4 empty:hidden">
        <p className="py-8 text-center text-muted">{t("nothing")}</p>
      </Autocomplete.Empty>
      <Autocomplete.List className="max-h-[50vh] overflow-y-auto p-2 empty:p-0">
        {(section: Section) => (
          <Autocomplete.Group key={section.value} items={section.items} className="pb-1">
            <Autocomplete.GroupLabel className="px-2.5 pt-2 pb-1 text-[12px] text-muted">
              {section.value}
            </Autocomplete.GroupLabel>
            <Autocomplete.Collection>
              {(item: Entry) => (
                <Autocomplete.Item
                  key={item.id}
                  value={item}
                  onClick={() => {
                    close();
                    item.run();
                  }}
                  className="group flex items-center gap-3 rounded-lg px-2.5 py-2 outline-none data-highlighted:bg-hover [&_svg]:size-4 [&_svg]:text-muted"
                >
                  {item.icon}
                  <span className="grow truncate">{item.title}</span>
                  {item.hint && (
                    <span dir="ltr" className="text-[12px] text-muted">
                      {item.hint}
                    </span>
                  )}
                  <CornerDownLeft className="flip hidden group-data-highlighted:block" aria-hidden />
                </Autocomplete.Item>
              )}
            </Autocomplete.Collection>
          </Autocomplete.Group>
        )}
      </Autocomplete.List>
    </Autocomplete.Root>
  );
}
