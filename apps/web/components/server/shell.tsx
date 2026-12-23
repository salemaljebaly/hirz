"use client";
import { ApiError, contract } from "@hirz/contracts";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect } from "react";
import { Splash } from "@/components/shell/splash";
import { Button } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";
import { Notice } from "@/components/ui/parts";
import { useApi, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";

export const serverPages = [
  { key: "overview", href: "/server" },
  { key: "organizations", href: "/server/organizations" },
  { key: "people", href: "/server/people" },
  { key: "log", href: "/server/log" },
] as const;

/** For whoever runs the server. It stands beside the organisations, so it opens also for somebody who is in none. */
export function ServerShell({ children }: { children: ReactNode }) {
  const t = useTranslations("server");
  const { data, error, refetch } = useApi(contract.organizations.session);
  const router = useRouter();
  const pathname = usePathname();
  const text = useErrorText();
  const signedOut = error instanceof ApiError && error.status === 401;
  const goTo = signedOut ? `/sign-in?next=${encodeURIComponent(pathname)}` : data && !data.administrator ? "/" : null;
  useEffect(() => {
    if (goTo) router.replace(goTo as "/");
  }, [goTo, router]);
  if (error && !signedOut && !data) return <Splash problem={text(error)} onRetry={() => void refetch()} />;
  if (!data || goTo) return <Splash />;
  return (
    <div className="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-8 sm:py-8">
      <header className="grid gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="flex items-center gap-2.5 text-lg font-semibold">
            <Mark className="size-6" />
            {t("title")}
          </span>
          <Link href="/" className="flex items-center gap-1.5 text-muted hover:text-ink">
            <ArrowLeft className="flip size-4" aria-hidden />
            {t("back")}
          </Link>
        </div>
        <nav aria-label={t("title")} className="flex gap-1 overflow-x-auto border-b border-line">
          {serverPages.map(({ key, href }) => {
            const current = pathname === href;
            return (
              <Link
                key={key}
                href={href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "border-b-2 px-3 pb-2.5 font-medium whitespace-nowrap",
                  current ? "border-ink" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {t(`pages.${key}`)}
              </Link>
            );
          })}
        </nav>
      </header>
      <main id="content" className="grid min-w-0 gap-5">
        {!data.actor.secondFactor && (
          <Notice
            tone="warn"
            action={
              <Button size="sm" onClick={() => router.push("/account")}>
                {t("setUp")}
              </Button>
            }
          >
            {t("needsSecondFactor")}
          </Notice>
        )}
        {children}
      </main>
    </div>
  );
}
