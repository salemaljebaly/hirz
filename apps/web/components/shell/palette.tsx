"use client";
import { contract } from "@hirz/contracts";
import { Boxes, Compass, KeyRound, Languages, Moon, Plus, ServerCog, Sun, UserRound } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useDeferredValue, useMemo, useState } from "react";
import { openTour } from "@/components/tour/tour";
import { type Entry, Finder, FinderList, type Section } from "@/components/ui/finder";
import { localeNames, locales } from "@/i18n/locales";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { usePagesOf } from "./navigation";
import { useLanguage, useTheme } from "./preferences";

const event = "hirz-palette";
export const openPalette = () => dispatchEvent(new Event(event));

/** Every page, project, secret and common action, from the keyboard. */
export const Palette = () => <Finder event={event}>{(close) => <Contents close={close} />}</Finder>;

function Contents({ close }: { close: () => void }) {
  const t = useTranslations("palette");
  const nav = useTranslations("nav");
  const tour = useTranslations("tour");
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
          {
            id: "tour",
            title: tour("title"),
            words: "tour onboarding help start",
            icon: <Compass />,
            run: openTour,
          },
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
    tour,
    router,
    can,
    organizationPages,
    projectPages,
    setTheme,
    setLanguage,
    administrator,
  ]);

  return (
    <FinderList
      title={t("title")}
      placeholder={slug ? t("placeholderProject") : t("placeholder")}
      nothing={t("nothing")}
      sections={sections}
      text={text}
      onText={setText}
      close={close}
    />
  );
}
