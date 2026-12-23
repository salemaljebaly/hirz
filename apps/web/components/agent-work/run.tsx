"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useChange } from "@/lib/api";

/** The commands that start an agent with this bundle. */
export function RunAgent({
  bundle,
  project,
  onClose,
}: {
  bundle: { name: string };
  project: string;
  onClose: () => void;
}) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const [way, setWay] = useState<"here" | "box">("here");
  const [task, setTask] = useState("");
  const start = useChange(contract.agentSessions.start);
  const token = start.data?.token;
  const load = `eval "$(curl -fsS -H "x-hirz-session: $HIRZ_AGENT_TOKEN" "$HIRZ_AGENT_PROXY/setup.sh")"`;
  return (
    <Drawer open wide onClose={onClose} title={t("runTitle", { name: bundle.name })} description={t("runText")}>
      <div className="grid gap-4">
        <Tabs
          label={t("where")}
          value={way}
          onChange={setWay}
          tabs={[
            { value: "here", title: t("runHere") },
            { value: "box", title: t("runBox") },
          ]}
        />
        {way === "here" ? (
          <>
            <CopyBlock value={`hirz with ${bundle.name} --project ${project} -- my-agent`} />
            <p className="text-muted">{t("runHereText")}</p>
          </>
        ) : token ? (
          <>
            <Notice tone="warn">{t("tokenOnce")}</Notice>
            <CopyBlock value={`export HIRZ_AGENT_TOKEN=${token}`} />
            <CopyBlock
              value={`docker run --rm -it --network hirz_agents \\\n  -e HIRZ_AGENT_PROXY=http://proxy:4180 -e HIRZ_AGENT_TOKEN \\\n  my-image sh -c '${load}; my-agent'`}
            />
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              start.mutate({ body: { project, bundle: bundle.name, task, name: bundle.name } });
            }}
          >
            <p className="text-muted">{t("runBoxText")}</p>
            <Field label={t("task")} hint={t("taskHint")} optional={common("optional")}>
              <Input value={task} onValueChange={(next) => setTask(String(next))} maxLength={2000} />
            </Field>
            <Button type="submit" look="primary" className="justify-self-end" busy={start.isPending}>
              {t("startSession")}
            </Button>
          </form>
        )}
        {(way === "here" || token) && (
          <div className="flex justify-end">
            <Button look="primary" onClick={onClose}>
              {common("done")}
            </Button>
          </div>
        )}
      </div>
    </Drawer>
  );
}
