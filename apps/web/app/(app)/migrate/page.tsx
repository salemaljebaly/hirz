"use client";
import { type CallArguments, contract, type MigrationKind, migrationKinds } from "@hirz/contracts";
import { ArrowRight, FolderInput } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { MoveReport } from "@/components/migrate/report";
import { MoveFrom } from "@/components/migrate/source";
import { Button, buttonStyle } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/field";
import { Gallery } from "@/components/ui/gallery";
import { Card, Notice, Page } from "@/components/ui/parts";
import { useChange, useErrorText } from "@/lib/api";

type Body = CallArguments<typeof contract.migrations.write>[0]["body"];
const kinds = (Object.keys(migrationKinds) as MigrationKind[]).sort(
  (a, b) => Number(b === "files") - Number(a === "files"),
);

/** Choose where from, look at what would happen, move, and see that everything arrived. */
export default function MigratePage() {
  const t = useTranslations("migrate");
  const text = useErrorText();
  const [kind, setKind] = useState<MigrationKind>();
  const [body, setBody] = useState<Body>();
  /** The environments of the source, so one that was left out can be taken again. */
  const [all, setAll] = useState<{ slug: string; name: string }[]>([]);
  const compare = useChange(contract.migrations.compare, { quiet: true });
  const write = useChange(contract.migrations.write, { quiet: true });
  const look = (next: Body) => {
    write.reset();
    compare.mutate(
      { body: next },
      {
        onSuccess: (report) => {
          if (!next.environments) setAll(report.environments);
          setBody(next);
        },
      },
    );
  };
  const again = () => {
    setBody(undefined);
    compare.reset();
    write.reset();
  };
  const report = write.data ?? compare.data;
  const moving = report?.environments.reduce((sum, one) => sum + one.create + one.update, 0) ?? 0;
  const taken = body?.environments ? Object.keys(body.environments) : all.map(({ slug }) => slug);
  const title = kind && (kind === "files" ? t("envFiles") : migrationKinds[kind].title);
  const toProject = report && (
    <Link href={`/projects/${report.project.slug}`} className={buttonStyle("primary")}>
      {t("open")}
      <ArrowRight className="flip size-4" aria-hidden />
    </Link>
  );
  return (
    <Page
      title={title ? t("from", { name: title }) : t("title")}
      description={
        write.data
          ? undefined
          : body && report
            ? t(report.project.isNew ? "intoNew" : "intoOld", { name: report.project.name })
            : t("text")
      }
    >
      {!kind ? (
        <Gallery
          label={t("choose")}
          tiles={kinds.map((key) =>
            key === "files"
              ? { key, title: t("envFiles"), hint: t("envFilesHint"), icon: <FolderInput /> }
              : { key, title: migrationKinds[key].title },
          )}
          onPick={setKind}
        />
      ) : !body || !report ? (
        <Card className="max-w-3xl p-5">
          <MoveFrom
            kind={kind}
            busy={compare.isPending}
            error={compare.error}
            onBack={() => {
              again();
              setKind(undefined);
            }}
            onDone={look}
          />
        </Card>
      ) : (
        <>
          {!!(write.error ?? compare.error) && <Notice tone="bad">{text(write.error ?? compare.error)}</Notice>}
          {write.data && (
            <Notice tone={report.requests.length ? "warn" : "good"} action={toProject}>
              {t(report.requests.length ? "someWait" : "allThere")}
            </Notice>
          )}
          {!write.data && all.length > 1 && (
            <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <legend className="mb-2 text-[13px] font-medium">{t("take")}</legend>
              {all.map(({ slug, name }) => (
                <Checkbox
                  key={slug}
                  label={name}
                  disabled={compare.isPending || (taken.length === 1 && taken[0] === slug)}
                  checked={taken.includes(slug)}
                  onCheckedChange={(on) => {
                    const next = on ? [...taken, slug] : taken.filter((other) => other !== slug);
                    look({ ...body, environments: Object.fromEntries(next.map((one) => [one, one])) });
                  }}
                />
              ))}
            </fieldset>
          )}
          <MoveReport report={report} />
          {!write.data && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button look="ghost" onClick={again}>
                {t("back")}
              </Button>
              <Button
                look="primary"
                busy={write.isPending}
                disabled={compare.isPending || !(moving || report.project.isNew)}
                onClick={() => write.mutate({ body: { ...body, id: report.id } })}
              >
                {t(write.isPending ? "moving" : "move", { count: moving })}
              </Button>
            </div>
          )}
        </>
      )}
    </Page>
  );
}
