"use client";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

const key = "hirz-advanced";
const subscribe = (listener: () => void) => {
  addEventListener(key, listener);
  addEventListener("storage", listener);
  return () => {
    removeEventListener(key, listener);
    removeEventListener("storage", listener);
  };
};

/**
 * Easy mode is where everybody starts: it leaves out what most people never
 * need. It is only a way of looking. Both modes work on the same things, so
 * nothing is converted, and what is in use is always shown.
 */
export function useAdvanced() {
  const advanced = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(key) === "yes",
    () => false,
  );
  return [
    advanced,
    (next: boolean) => {
      localStorage.setItem(key, next ? "yes" : "no");
      dispatchEvent(new Event(key));
    },
  ] as const;
}

/** Shown in advanced mode, and in easy mode too when it is already in use. */
export function Advanced({
  used = false,
  otherwise = null,
  children,
}: {
  used?: boolean;
  otherwise?: ReactNode;
  children: ReactNode;
}) {
  const [advanced] = useAdvanced();
  return advanced || used ? children : otherwise;
}

/** At the end of a page or a form that leaves something out. */
export function MoreOptions({ what }: { what: string }) {
  const t = useTranslations("advanced");
  const [advanced, setAdvanced] = useAdvanced();
  if (advanced) return null;
  return (
    <Button
      type="button"
      look="ghost"
      size="sm"
      className="h-auto max-w-full shrink justify-self-start py-1.5 text-start whitespace-normal"
      icon={<SlidersHorizontal className="size-4" />}
      onClick={() => setAdvanced(true)}
    >
      {t("more", { what })}
    </Button>
  );
}
