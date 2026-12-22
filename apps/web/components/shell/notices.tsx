"use client";
import { Popover } from "@base-ui/react/popover";
import { contract } from "@hirz/contracts";
import { Bell } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { useApi, useChange } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useDates } from "@/lib/format";
import { useNoticeText } from "@/lib/notices";

/** What this person was told. The number is what they have not looked at. */
export function Notices() {
  const t = useTranslations("notices");
  const says = useNoticeText();
  const { ago } = useDates();
  const [open, setOpen] = useState(false);
  const { data } = useApi(contract.notices.list, { query: { limit: "20" } }, { refetchInterval: 30_000 });
  const read = useChange(contract.notices.read, { quiet: true });
  const unread = data?.unread ?? 0;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <IconButton
            label={unread ? t("unread", { count: unread }) : t("title")}
            className="relative"
            icon={
              <>
                <Bell className="size-4" aria-hidden />
                {unread > 0 && (
                  <span
                    aria-hidden
                    className="absolute end-0.5 top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-brand px-0.5 text-[10px] leading-none font-semibold text-on-brand"
                  >
                    {unread}
                  </span>
                )}
              </>
            }
          />
        }
      />
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="end" className="z-50">
          <Popover.Popup className="popup w-88 max-w-[calc(100vw-2rem)] overflow-hidden outline-none">
            <div className="flex h-11 items-center justify-between gap-3 border-b border-line ps-4 pe-2">
              <Popover.Title className="font-semibold">{t("title")}</Popover.Title>
              {unread > 0 && (
                <Button look="ghost" size="sm" busy={read.isPending} onClick={() => read.mutate({ body: {} })}>
                  {t("readAll")}
                </Button>
              )}
            </div>
            {!data?.items.length ? (
              <p className="px-4 py-8 text-center text-muted">{t("empty")}</p>
            ) : (
              <ul className="max-h-96 divide-y divide-line overflow-y-auto">
                {data.items.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={item.page as Route}
                      onClick={() => {
                        setOpen(false);
                        if (!item.read) read.mutate({ body: { ids: [item.id] } });
                      }}
                      className="flex gap-3 px-4 py-3 hover:bg-hover"
                    >
                      <span
                        aria-hidden
                        className={cn("mt-1.5 size-2 shrink-0 rounded-full", item.read ? "bg-transparent" : "bg-brand")}
                      />
                      <span className="grid gap-0.5">
                        <span className={cn(!item.read && "font-medium")}>{says(item)}</span>
                        <span className="text-[13px] text-muted">{ago(item.at)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="border-t border-line p-1.5">
              <Link
                href="/account#mails"
                onClick={() => setOpen(false)}
                className="block rounded-md px-2.5 py-1.5 text-[13px] text-muted hover:bg-hover hover:text-ink"
              >
                {t("chooseMails")}
              </Link>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
