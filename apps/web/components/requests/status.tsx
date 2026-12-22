"use client";
import type { Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Badge, type Tone } from "@/components/ui/parts";

export type ApprovalRequest = Answer<typeof contract.requests.list>["items"][number];
const tones: Record<ApprovalRequest["status"], Tone> = {
  open: "info",
  approved: "good",
  merged: "good",
  refused: "bad",
  canceled: "neutral",
  expired: "neutral",
  outdated: "warn",
};
export function Status({ request }: { request: Pick<ApprovalRequest, "status" | "brokeGlass"> }) {
  const t = useTranslations("requests");
  return (
    <span className="flex flex-wrap gap-1.5">
      <Badge tone={tones[request.status]}>{t(`statuses.${request.status}`)}</Badge>
      {request.brokeGlass && <Badge tone="warn">{t("brokeGlass")}</Badge>}
    </span>
  );
}
