"use client";
import { Boxes, Cloud, Container, Server } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, Input } from "@/components/ui/field";
import { domainOf, guideOf, places, stepsFor, type Wish } from "@/lib/docs/deploy";
import { hrefOf } from "@/lib/docs/pages";
import { Sample } from "../sample";
import { Choice } from "./choice";
import { Try } from "./frame";
import { Switch } from "./switch";

const icons = { docker: Container, server: Server, kubernetes: Boxes, aws: Cloud, google: Cloud, azure: Cloud };

/** Asks where Hirz should run, and writes the commands for it. */
export function DeployChooser() {
  const t = useTranslations("docs.deploy");
  const [wish, setWish] = useState<Wish>({
    place: "server",
    domain: "",
    backups: false,
    ingress: "nginx",
    safe: true,
  });
  const change = (part: Partial<Wish>) => setWish((now) => ({ ...now, ...part }));
  const { place, domain, backups, ingress, safe } = wish;
  return (
    <Try title={t("title")} about={t("about")}>
      <Choice
        label={t("where")}
        options={places.map((value) => {
          const Icon = icons[value];
          return { value, title: t(`places.${value}`), icon: <Icon aria-hidden /> };
        })}
        value={place}
        onChange={(place) => change({ place })}
      />
      {place !== "azure" && (
        <Field
          label={t("domain")}
          optional={place === "kubernetes" ? undefined : t("optional")}
          hint={t(place === "kubernetes" ? "domainNeeded" : "domainHint")}
          error={domain && !domainOf(domain) ? t("noDomain") : undefined}
        >
          <Input
            dir="ltr"
            value={domain}
            placeholder="secrets.example.com"
            onChange={(e) => change({ domain: e.target.value })}
          />
        </Field>
      )}
      {place === "server" && (
        <Switch label={t("backups")} hint={t("backupsHint")} on={backups} onChange={(backups) => change({ backups })} />
      )}
      {place === "kubernetes" && (
        <>
          <Choice
            label={t("ingress")}
            options={[
              { value: "nginx", title: "nginx" },
              { value: "traefik", title: t("traefik") },
            ]}
            value={ingress}
            onChange={(ingress) => change({ ingress })}
          />
          <Switch label={t("safe")} hint={t("safeHint")} on={safe} onChange={(safe) => change({ safe })} />
        </>
      )}
      <ol className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t border-line pt-4">
        {stepsFor(wish).map(({ does, language, text }, i) => (
          <li key={does} className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <p className="flex items-center gap-2 font-medium">
              <span className="grid size-5 place-items-center rounded-full bg-strong text-[11px] text-on-strong">
                {i + 1}
              </span>
              {t(`steps.${does}`)}
            </p>
            <Sample text={text} language={language} />
          </li>
        ))}
      </ol>
      <p className="text-muted">
        {t(`after.${place}`)}{" "}
        <Link
          href={hrefOf(guideOf(place)) as "/"}
          className="font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
        >
          {t("guide")}
        </Link>
      </p>
    </Try>
  );
}
