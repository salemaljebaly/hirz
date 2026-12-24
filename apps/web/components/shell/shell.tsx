"use client";
import { Dialog } from "@base-ui/react/dialog";
import { contract } from "@hirz/contracts";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronsUpDown,
  Compass,
  LogOut,
  Menu as MenuIcon,
  Plus,
  Search,
  ServerCog,
  UserRound,
  X,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { openTour, Tour } from "@/components/tour/tour";
import { Button, IconButton } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";
import { Menu, MenuItem, MenuLink, MenuSeparator, MenuTitle } from "@/components/ui/menu";
import { Notice, Skeleton } from "@/components/ui/parts";
import { startAt } from "@/lib/after-sign-in";
import { useApi, useChange } from "@/lib/api";
import { auth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { usePagesOf } from "./navigation";
import { Notices } from "./notices";
import { openPalette, Palette } from "./palette";
import { PreferenceItems, useMailLanguage } from "./preferences";

const row =
  "flex h-9 items-center gap-2.5 rounded-lg px-2.5 transition-colors hover:bg-hover [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted";

function OrganizationSwitcher() {
  const t = useTranslations("shell");
  const { organization } = useSession();
  const { data } = useApi(contract.organizations.list);
  const enter = useChange(contract.organizations.enter, { onDone: () => startAt("/") });
  return (
    <Menu
      align="start"
      trigger={
        <button type="button" className={cn(row, "w-full font-semibold")}>
          <Mark className="size-5! text-ink!" />
          <span className="grow truncate text-start">{organization.name}</span>
          <ChevronsUpDown aria-hidden />
        </button>
      }
    >
      <MenuTitle>{t("organizations")}</MenuTitle>
      {data?.items.map((item) => (
        <MenuItem key={item.id} onSelect={() => item.id !== organization.id && enter.mutate({ organization: item.id })}>
          <span className="grow truncate">{item.name}</span>
          {item.id === organization.id && <Check aria-hidden />}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuLink link={<Link href="/welcome" />} icon={<Plus />}>
        {t("newOrganization")}
      </MenuLink>
    </Menu>
  );
}

function PersonMenu({ onGo }: { onGo?: () => void }) {
  const t = useTranslations("shell");
  const docs = useTranslations("docs");
  const tour = useTranslations("tour");
  const { actor, administrator } = useSession();
  const signOut = async () => {
    await auth.signOut();
    startAt("/sign-in");
  };
  return (
    <Menu
      align="start"
      trigger={
        <button type="button" className={cn(row, "w-full")}>
          <span
            aria-hidden
            className="grid size-6 place-items-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand"
          >
            {actor.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="grow truncate text-start">{actor.name}</span>
          <ChevronsUpDown aria-hidden />
        </button>
      }
    >
      <MenuTitle>
        <span dir="ltr">{actor.email}</span>
      </MenuTitle>
      <MenuLink link={<Link href="/account" />} icon={<UserRound />}>
        {t("account")}
      </MenuLink>
      {administrator && (
        <MenuLink link={<Link href="/server" />} icon={<ServerCog />}>
          {t("server")}
        </MenuLink>
      )}
      <MenuLink link={<Link href={"/docs" as "/"} />} icon={<BookOpen />}>
        {docs("title")}
      </MenuLink>
      <MenuItem
        icon={<Compass />}
        onSelect={() => {
          onGo?.();
          openTour();
        }}
      >
        {tour("title")}
      </MenuItem>
      <MenuSeparator />
      <PreferenceItems />
      <MenuSeparator />
      <MenuItem icon={<LogOut className="flip" />} onSelect={signOut}>
        {t("signOut")}
      </MenuItem>
    </Menu>
  );
}

function Navigation({ onGo }: { onGo?: () => void }) {
  const t = useTranslations("shell");
  const nav = useTranslations("nav");
  const params = useParams<{ project?: string }>();
  const pathname = usePathname();
  // A request belongs to a project, but its page is one of the organisation.
  const slug = pathname.startsWith("/projects/") ? params.project : undefined;
  const { data: project } = useApi(contract.projects.get, { project: slug ?? "" }, { enabled: !!slug });
  const pages = usePagesOf(slug ? (project ?? { slug, actions: [] }) : undefined);
  const root = slug ? `/projects/${slug}` : "/";
  return (
    <nav aria-label={t("mainNavigation")} className="grid gap-0.5">
      {slug && (
        <>
          <Link href="/" className={cn(row, "text-muted")} {...(onGo && { onClick: onGo })}>
            <ArrowLeft className="flip" aria-hidden />
            {nav("projects")}
          </Link>
          <div className="truncate px-2.5 pt-3 pb-1.5 font-semibold">
            {project?.name ?? <Skeleton className="h-4 w-24" />}
          </div>
        </>
      )}
      {pages.map(({ key, href, title, icon: Icon }) => {
        const current = href === root ? pathname === root : pathname.startsWith(href);
        return (
          <Link
            key={key}
            href={href as Route}
            data-page={key}
            {...(onGo && { onClick: onGo })}
            aria-current={current ? "page" : undefined}
            className={cn(row, current ? "bg-hover font-medium [&_svg]:text-ink" : "text-muted hover:text-ink")}
          >
            <Icon aria-hidden />
            {title}
          </Link>
        );
      })}
    </nav>
  );
}

function Sidebar({ onGo }: { onGo?: () => void }) {
  const t = useTranslations("shell");
  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <div className="flex items-center gap-1">
        <div className="min-w-0 grow">
          <OrganizationSwitcher />
        </div>
        {!onGo && <Notices />}
      </div>
      <button
        type="button"
        onClick={openPalette}
        className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-muted hover:border-line-strong"
      >
        <Search className="size-4" aria-hidden />
        <span className="grow text-start">{t("find")}</span>
        <kbd dir="ltr" className="font-sans text-[11px] text-faint">
          Ctrl K
        </kbd>
      </button>
      <div className="grow overflow-y-auto">
        <Navigation {...(onGo && { onGo })} />
      </div>
      <PersonMenu {...(onGo && { onGo })} />
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const t = useTranslations("shell");
  const { actor } = useSession();
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useMailLanguage();
  const stop = useChange(contract.organizations.stopAssuming, { onDone: () => startAt("/") });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page closes the drawer
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div className="lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-raised focus:px-3 focus:py-2"
      >
        {t("skip")}
      </a>
      <aside className="sticky top-0 hidden h-dvh border-e border-line lg:block">
        <Sidebar />
      </aside>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-page/90 px-4 backdrop-blur lg:hidden">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <Mark className="size-5" />
          Hirz
        </Link>
        <div className="flex">
          <Notices />
          <IconButton label={t("find")} onClick={openPalette} icon={<Search className="size-4" />} />
          <IconButton label={t("menu")} onClick={() => setOpen(true)} icon={<MenuIcon className="size-4" />} />
        </div>
      </header>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="overlay" />
          <Dialog.Popup className="fixed inset-y-0 start-0 z-40 w-72 max-w-[85vw] border-e border-line bg-page">
            <Dialog.Title className="sr-only">{t("menu")}</Dialog.Title>
            <Dialog.Close
              render={<IconButton label={t("closeMenu")} icon={<X className="size-4" />} />}
              className="absolute end-[-2.75rem] top-3 bg-raised"
            />
            <Sidebar onGo={() => setOpen(false)} />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      <main id="content" className="min-w-0 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto grid max-w-6xl gap-5">
          {actor.assumedBy && (
            <Notice
              tone="warn"
              action={
                <Button size="sm" busy={stop.isPending} onClick={() => stop.mutate(undefined)}>
                  {t("stopAssuming")}
                </Button>
              }
            >
              {t("assuming", { name: actor.name })}
            </Notice>
          )}
          {children}
        </div>
      </main>
      <Palette />
      <Tour />
    </div>
  );
}
