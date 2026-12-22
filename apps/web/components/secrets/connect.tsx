"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { usePlace } from "./place";

/** The shortest way from here to a running app: three commands, ready to paste. */
export function ConnectApp({ onClose }: { onClose: () => void }) {
  const t = useTranslations("secrets.connect");
  const project = useProject();
  const place = usePlace();
  const [environment, setEnvironment] = useState(place.environment?.slug ?? project.environments[0]?.slug ?? "");
  const create = useChange(contract.tokens.create);
  const server = typeof location === "undefined" ? "" : location.origin;
  const steps = [
    { title: t("install"), code: "npm install -g @hirz/cli" },
    { title: t("signIn"), code: `hirz login --server ${server}` },
    {
      title: t("run"),
      code: `hirz link ${project.slug} --environment ${environment}${place.path === "/" ? "" : ` --path ${place.path}`}\nhirz run -- npm start`,
    },
  ];
  return (
    <Dialog open wide onClose={onClose} title={t("title")} description={t("text")}>
      <div className="grid gap-5">
        <div className="flex items-center gap-3">
          <span>{t("environment")}</span>
          <Select
            label={t("environment")}
            className="w-48"
            value={environment}
            onChange={setEnvironment}
            options={project.environments.map((e) => ({ value: e.slug, label: e.name }))}
          />
        </div>
        <ol className="grid gap-4">
          {steps.map((step, i) => (
            <li key={step.code} className="grid gap-1.5">
              <span className="font-medium">
                {i + 1}. {step.title}
              </span>
              <CopyBlock value={step.code} />
            </li>
          ))}
        </ol>
        <div className="grid gap-2 border-t border-line pt-4">
          <span className="font-medium">{t("server")}</span>
          <p className="text-muted">{t("serverText")}</p>
          {create.data ? (
            <>
              <Notice tone="warn">{t("once")}</Notice>
              <CopyBlock
                value={`HIRZ_URL=${server}\nHIRZ_TOKEN=${create.data.token}\nHIRZ_PROJECT=${project.slug}\nHIRZ_ENVIRONMENT=${environment}`}
              />
            </>
          ) : (
            <Button
              className="justify-self-start"
              busy={create.isPending}
              onClick={() =>
                create.mutate({
                  body: {
                    name: `${project.name}, ${environment}`.slice(0, 100),
                    limits: [
                      {
                        effect: "allow",
                        actions: ["project.read", "secrets.list", "secrets.read"],
                        environments: [environment],
                      },
                    ],
                  },
                })
              }
            >
              {t("makeToken")}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
