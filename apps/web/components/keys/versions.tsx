"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/dialog";
import { Badge, Skeleton } from "@/components/ui/parts";
import { useApi, useChange } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import type { Key } from "./form";

export function KeyVersions({ of: key, onClose }: { of: Key; onClose: () => void }) {
  const t = useTranslations("keys");
  const { ago, full } = useDates();
  const project = useProject();
  const place = { project: project.slug, key: key.id };
  const { data } = useApi(contract.keys.get, place, { refetchInterval: 5000 });
  const change = useChange(contract.keys.version);
  return (
    <Drawer open wide onClose={onClose} title={key.name} description={t("versionsText")}>
      {!data ? (
        <Skeleton className="h-32 rounded-lg" />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.versions.map(({ version, state, origin, uses, lastUsedAt, createdAt }) => (
            <li key={version} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
              <span className="font-medium">{t("version", { version })}</span>
              {version === data.version && <Badge tone="good">{t("newest")}</Badge>}
              {state === "off" && <Badge tone="warn">{t("states.off")}</Badge>}
              {origin === "imported" && <Badge>{t("imported")}</Badge>}
              <span className="text-[13px] text-muted">
                <time dateTime={createdAt} title={full(createdAt)}>
                  {t("madeAt", { when: ago(createdAt) })}
                </time>
                {` · ${t("used", { count: uses })}`}
                {lastUsedAt && ` · ${t("lastUse", { when: ago(lastUsedAt) })}`}
              </span>
              {project.can("keys.manage") && version !== data.version && (
                <Button
                  size="sm"
                  className="ms-auto"
                  busy={change.isPending && change.variables?.version === String(version)}
                  onClick={() =>
                    change.mutate({
                      ...{ ...place, version: String(version) },
                      body: { state: state === "on" ? "off" : "on" },
                    })
                  }
                >
                  {t(state === "on" ? "turnOff" : "turnOn")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
