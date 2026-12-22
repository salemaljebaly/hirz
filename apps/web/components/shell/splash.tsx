"use client";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Mark } from "@/components/ui/mark";

export function Splash({ problem, onRetry }: { problem?: string; onRetry?: () => void }) {
  const t = useTranslations("common");
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
      <Mark className={problem ? "size-9" : "size-9 animate-pulse"} />
      {problem ? (
        <>
          <p role="alert">{problem}</p>
          <Button onClick={onRetry}>{t("tryAgain")}</Button>
        </>
      ) : (
        <span role="status" className="sr-only">
          {t("loading")}
        </span>
      )}
    </main>
  );
}
