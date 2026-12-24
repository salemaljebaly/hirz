"use client";
import { contract } from "@hirz/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Boxes, ChevronRight, FolderInput, SlidersHorizontal, UsersRound } from "lucide-react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePagesOf } from "@/components/shell/navigation";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { useAdvanced } from "@/lib/advanced";
import { refresh, useApi } from "@/lib/api";
import { auth } from "@/lib/auth";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { Scene, scenes } from "./scenes";
import { steps } from "./steps";

const event = "hirz-tour";
export const openTour = () => dispatchEvent(new Event(event));

/**
 * What the product can do, for somebody who sees it for the first time. It opens by itself once, on the first page
 * only, so it never stands between somebody and what a link brought them to. After that it opens when it is asked for.
 */
export function Tour() {
  const { toured } = useSession();
  const pathname = usePathname();
  const queries = useQueryClient();
  const seen = useRef(toured);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (pathname === "/" && !location.search && !seen.current) setOpen(true);
  }, [pathname]);
  useEffect(() => {
    const show = () => setOpen(true);
    addEventListener(event, show);
    return () => removeEventListener(event, show);
  }, []);
  const close = () => {
    setOpen(false);
    if (seen.current) return;
    seen.current = true;
    // When this fails the tour opens once more another day, and nothing is lost.
    void auth.updateUser({ toured: true }).then(({ error }) => {
      if (!error) void refresh(queries);
    });
  };
  return open && <Steps onClose={close} />;
}

function Steps({ onClose }: { onClose: () => void }) {
  const t = useTranslations("tour");
  const common = useTranslations("common");
  const projects = useTranslations("projects");
  const router = useRouter();
  const { can } = useSession();
  const [at, setAt] = useState(0);
  const step = steps[at]!;
  const last = steps.length - 1;
  const { data: list } = useApi(contract.projects.list);
  const pages = usePages(list?.items[0]?.slug);
  const here = step.pages.flatMap((key) => pages.find((page) => page.key === key) ?? []);
  const go = (href: string) => {
    onClose();
    router.push(href as "/");
  };
  const move = (by: number) => setAt((now) => Math.min(Math.max(now + by, 0), last));
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const forward = (e.key === "ArrowRight") === (getComputedStyle(e.currentTarget).direction === "ltr");
    move(forward ? 1 : -1);
  };
  const fresh = list?.items.length === 0 && can("projects.create");
  return (
    <Drawer
      open
      onClose={onClose}
      title={t("title")}
      description={at ? t("step", { step: at, count: last }) : undefined}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrows only repeat what the buttons do */}
      <div onKeyDown={keys}>
        <div className="grid gap-5">
          {at > 0 && <Progress at={at} onGo={setAt} />}
          <div key={step.key} className="grid min-h-[31.5rem] sm:min-h-[29rem] content-start gap-5">
            {step.key in scenes && <Scene of={step.key as keyof typeof scenes} />}
            <div aria-live="polite" className="grid gap-1.5">
              <h2 className="text-lg font-semibold tracking-tight">{t(`${step.key}.title`)}</h2>
              <p className="text-pretty text-muted">{t(`${step.key}.text`)}</p>
            </div>
            {step.key === "more" ? (
              <Choices>
                {step.pages.map((key) => {
                  const page = pages.find((one) => one.key === key);
                  return (
                    <Choice
                      key={key}
                      icon={page && <page.icon />}
                      title={t(`more.${key as "keys"}`)}
                      {...(page && { onPick: () => go(page.href) })}
                    />
                  );
                })}
              </Choices>
            ) : step.key === "begin" ? (
              <Begin go={go} />
            ) : (
              here.length > 0 && (
                <nav aria-label={t("open")} className="flex flex-wrap gap-2">
                  {here.map(({ key, href, title, icon: Icon }) => (
                    <Button key={key} size="sm" icon={<Icon className="size-4 text-muted" />} onClick={() => go(href)}>
                      {title}
                    </Button>
                  ))}
                </nav>
              )
            )}
          </div>
        </div>
        <DialogActions onCancel={() => (at ? move(-1) : onClose())} cancel={at ? common("back") : t("notNow")}>
          {at === 0 && fresh && <Button onClick={() => go("/?new=1")}>{projects("new")}</Button>}
          <Button look="primary" onClick={() => (at === last ? onClose() : move(1))}>
            {at === 0 ? t("start") : at === last ? t("finish") : common("next")}
          </Button>
        </DialogActions>
      </div>
      <Lifted pages={here} />
    </Drawer>
  );
}

/** Every page this person may open: of the project they are in, or else of their first one, and of the organisation. */
function usePages(first?: string) {
  const { project: current } = useParams<{ project?: string }>();
  const pathname = usePathname();
  const slug = (pathname.startsWith("/projects/") && current) || first;
  const { data: project } = useApi(contract.projects.get, { project: slug ?? "" }, { enabled: !!slug });
  return [...usePagesOf(project ?? { slug: "", actions: [] }), ...usePagesOf()];
}

function Progress({ at, onGo }: { at: number; onGo: (step: number) => void }) {
  const t = useTranslations("tour");
  return (
    <ol aria-label={t("steps")} className="flex gap-1.5">
      {steps.slice(1).map(({ key }, i) => (
        <li key={key} className="grow">
          <button
            type="button"
            aria-label={t("goTo", { step: i + 1, title: t(`${key}.title`) })}
            aria-current={at === i + 1 ? "step" : undefined}
            onClick={() => onGo(i + 1)}
            className="group flex h-6 w-full items-center"
          >
            <span
              className={cn(
                "h-1 w-full rounded-full transition-colors",
                i < at ? "bg-brand" : "bg-line-strong group-hover:bg-faint",
              )}
            />
          </button>
        </li>
      ))}
    </ol>
  );
}

const Choices = ({ children }: { children: ReactNode }) => <ul className="grid gap-2">{children}</ul>;
/** Something to go to. What this person cannot open yet is still told, without a button. */
function Choice({
  icon,
  title,
  text,
  onPick,
}: {
  icon?: ReactNode;
  title: string;
  text?: string;
  onPick?: () => void;
}) {
  const inside = (
    <>
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-muted [&_svg]:size-4"
      >
        {icon}
      </span>
      <span className="grid grow">
        <span className="font-medium">{title}</span>
        {text && <span className="text-[13px] text-muted">{text}</span>}
      </span>
    </>
  );
  const frame = "flex w-full items-center gap-3 rounded-xl border border-line bg-surface p-2.5 text-start";
  return (
    <li>
      {onPick ? (
        <button
          type="button"
          onClick={onPick}
          className={cn(frame, "transition-colors hover:border-line-strong hover:bg-hover")}
        >
          {inside}
          <ChevronRight aria-hidden className="flip size-4 shrink-0 text-faint" />
        </button>
      ) : (
        <div className={frame}>{inside}</div>
      )}
    </li>
  );
}

function Begin({ go }: { go: (href: string) => void }) {
  const t = useTranslations("tour.begin");
  const tour = useTranslations("tour");
  const { can } = useSession();
  const [advanced, setAdvanced] = useAdvanced();
  return (
    <>
      <Choices>
        {can("projects.create") && (
          <>
            <Choice icon={<Boxes />} title={t("project")} text={t("projectText")} onPick={() => go("/?new=1")} />
            <Choice icon={<FolderInput />} title={t("move")} text={t("moveText")} onPick={() => go("/migrate")} />
          </>
        )}
        {can("members.manage") && (
          <Choice icon={<UsersRound />} title={t("people")} text={t("peopleText")} onPick={() => go("/people")} />
        )}
        <Choice icon={<BookOpen />} title={t("docs")} text={t("docsText")} onPick={() => go("/docs")} />
        <Choice
          icon={<SlidersHorizontal />}
          title={t(advanced ? "easy" : "advanced")}
          text={t(advanced ? "easyText" : "advancedText")}
          onPick={() => setAdvanced(!advanced)}
        />
      </Choices>
      <p className="text-[13px] text-muted">
        {tour.rich("again", {
          keys: () => (
            <kbd dir="ltr" className="rounded border border-line bg-sunken px-1 font-sans text-[12px]">
              Ctrl K
            </kbd>
          ),
        })}
      </p>
    </>
  );
}

/** The places of a step, lifted out of the shade over the menu, so one knows where to find them later. */
function Lifted({ pages }: { pages: ReturnType<typeof usePages> }) {
  const [places, setPlaces] = useState<{ key: string; box: DOMRect }[]>([]);
  const names = pages.map(({ key }) => key).join(" ");
  useEffect(() => {
    const measure = () =>
      setPlaces(
        names.split(" ").flatMap((key) => {
          const link = document.querySelector(`aside [data-page="${key}"]`);
          link?.scrollIntoView({ block: "nearest" });
          const box = link?.getBoundingClientRect();
          return box?.width ? { key, box } : [];
        }),
      );
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [names]);
  return createPortal(
    <div aria-hidden>
      {places.map(({ key, box: { left, top, width, height } }) => {
        const page = pages.find((one) => one.key === key);
        return (
          page && (
            <span
              key={key}
              data-lifted={key}
              style={{ left, top, width, height }}
              className="arrive pointer-events-none fixed z-50 flex items-center gap-2.5 rounded-lg bg-raised px-2.5 font-medium outline-2 outline-brand [&_svg]:size-4 [&_svg]:text-brand"
            >
              <page.icon />
              {page.title}
            </span>
          )
        );
      })}
    </div>,
    document.body,
  );
}
