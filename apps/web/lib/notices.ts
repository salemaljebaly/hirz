"use client";
import type { Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";

export type NoticeItem = Answer<typeof contract.notices.list>["items"][number];

/** What a notice says. The server gives the names, the sentence is ours. */
export function useNoticeText() {
  const t = useTranslations("notices.says");
  return ({ kind, data }: NoticeItem) => {
    if (kind === "request-open" && data.certificate) return t("request-open-certificate", data);
    if (kind === "request-open") return t(data.access ? "request-open-access" : "request-open", data);
    if (kind === "request-closed") return t(`request-closed.${data.status as "merged"}`, data);
    if (kind === "certificate-ending")
      return t(`certificate-ending.${data.kind as "certificate"}`, { ...data, days: Number(data.days) });
    return t(kind, data);
  };
}
