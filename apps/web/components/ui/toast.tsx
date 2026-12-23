"use client";
import { Toast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/cn";
import { buttonStyle } from "./button";

export const toasts = Toast.createToastManager<{ requestId?: string }>();
export const say = (title: string) => toasts.add({ title, type: "good" });
export const complain = (title: string, requestId?: string) =>
  toasts.add({
    title,
    type: "bad",
    priority: "high",
    timeout: 8000,
    data: requestId ? { requestId } : {},
  });

function List() {
  const t = useTranslations("common");
  const { toasts: list } = Toast.useToastManager<{ requestId?: string }>();
  return list.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      className="popup flex w-full items-start gap-3 p-3.5 transition-all data-ending-style:-translate-y-2 md:data-ending-style:translate-y-2"
    >
      {toast.type === "bad" ? (
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden />
      ) : (
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
      )}
      <div className="grid grow gap-0.5">
        <Toast.Title className="font-medium" />
        {toast.data?.requestId && (
          <span dir="ltr" className="font-mono text-[11px] text-muted">
            {toast.data.requestId}
          </span>
        )}
      </div>
      <Toast.Close aria-label={t("close")} className={cn(buttonStyle("ghost", "icon"), "-m-1.5")}>
        <X className="size-4" aria-hidden />
      </Toast.Close>
    </Toast.Root>
  ));
}
export function Toasts() {
  return (
    <Toast.Provider toastManager={toasts} timeout={4000}>
      <Toast.Portal>
        {/* Not at the end, where the drawer is: it would cover the title of the next one. */}
        <Toast.Viewport className="fixed inset-x-0 top-4 z-50 mx-auto flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 md:top-auto md:start-4 md:end-auto md:bottom-4 md:mx-0">
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
