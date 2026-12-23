"use client";
import { type Answer, contract, dynamicKinds, type LeaseState } from "@hirz/contracts";
import { KeyRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Place } from "@/components/place-fields";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { Checkbox, Toggle } from "@/components/ui/field";
import { Letters } from "@/components/ui/gallery";
import { Badge, Code, Notice, type Tone } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Lease = Answer<typeof contract.dynamic.leases>["items"][number];
const tones: Record<LeaseState, Tone> = {
  issuing: "info",
  active: "good",
  ending: "warn",
  ended: "neutral",
  failed: "bad",
};

/** Who has something now, until when, and the button that ends it. */
export function Leases() {
  const t = useTranslations("dynamic");
  const project = useProject();
  const [all, setAll] = useState(false);
  const [ending, setEnding] = useState<Lease>();
  const result = useApi(
    contract.dynamic.leases,
    { project: project.slug, query: { all: String(all) } },
    { refetchInterval: 5000, keep: true },
  );
  return (
    <div className="grid gap-4">
      <div className="justify-self-start">
        <Toggle label={t("showEnded")} checked={all} onCheckedChange={setAll} />
      </div>
      <Records result={result} icon={<KeyRound />} empty={t("noLeases")} emptyText={t("noLeasesText")}>
        {(lease) => <LeaseCard key={lease.id} lease={lease} onEnd={() => setEnding(lease)} />}
      </Records>
      {ending && <EndLease lease={ending} onClose={() => setEnding(undefined)} />}
    </div>
  );
}

function LeaseCard({ lease, onEnd }: { lease: Lease; onEnd: () => void }) {
  const t = useTranslations("dynamic");
  const { ago, full } = useDates();
  const project = useProject();
  const renew = useChange(contract.dynamic.renew);
  const open = lease.state === "active" || lease.state === "ending";
  const { title } = dynamicKinds[lease.dynamic.kind];
  return (
    <RecordCard
      title={
        <>
          <Letters of={title} />
          <bdi>{lease.dynamic.name}</bdi>
        </>
      }
      badges={<Badge tone={tones[lease.state]}>{t(`states.${lease.state}`)}</Badge>}
      text={
        <>
          <bdi>{lease.holder.name}</bdi>
          {" · "}
          <Place of={lease} />
          {" · "}
          <time dateTime={lease.expiresAt} title={full(lease.expiresAt)}>
            {open
              ? t("until", { when: ago(lease.expiresAt) })
              : t("endedAt", { when: ago(lease.endedAt ?? lease.expiresAt) })}
          </time>
        </>
      }
      actions={
        open &&
        project.can("dynamic.lease") && (
          <>
            {lease.renews && lease.state === "active" && (
              <Button
                size="sm"
                busy={renew.isPending}
                disabled={lease.expiresAt >= lease.latest}
                onClick={() => renew.mutate({ project: project.slug, lease: lease.id, body: {} })}
              >
                {t("renew")}
              </Button>
            )}
            <Button size="sm" onClick={onEnd}>
              {t("end")}
            </Button>
          </>
        )
      }
    >
      <p className="text-[13px] text-muted">
        {t.rich("calledThere", { name: () => <Code className="break-all">{lease.name}</Code> })}
      </p>
      {lease.problem && (
        <Notice tone={lease.state === "ending" ? "warn" : "bad"}>
          <bdi className="text-[13px]">{lease.problem}</bdi>
        </Notice>
      )}
    </RecordCard>
  );
}

function EndLease({ lease, onClose }: { lease: Lease; onClose: () => void }) {
  const t = useTranslations("dynamic");
  const project = useProject();
  const [forget, setForget] = useState(false);
  const end = useChange(contract.dynamic.end, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={t("endTitle", { name: lease.dynamic.name })}
      description={
        <span className="grid gap-3">
          {t("endText", { name: lease.holder.name })}
          {lease.state === "ending" && <Checkbox label={t("forget")} checked={forget} onCheckedChange={setForget} />}
        </span>
      }
      action={t("end")}
      busy={end.isPending}
      onConfirm={() => end.mutate({ project: project.slug, lease: lease.id, body: { forget } })}
    />
  );
}
