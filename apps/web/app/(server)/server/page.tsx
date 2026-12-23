"use client";
import { contract } from "@hirz/contracts";
import { useFormatter, useTranslations } from "next-intl";
import { Card, Code, Notice, Page, Skeleton } from "@/components/ui/parts";
import { Pairs } from "@/components/ui/record";
import { useApi, useErrorText } from "@/lib/api";
import { useNumbers } from "@/lib/format";

const counted = ["organizations", "people", "projects", "secrets", "machines"] as const;

export default function ServerPage() {
  const t = useTranslations("server.overview");
  const text = useErrorText();
  const format = useFormatter();
  const { count, size } = useNumbers();
  const { data, error } = useApi(contract.server.overview, {}, { refetchInterval: 30_000 });
  if (error && !data) return <Notice tone="bad">{text(error)}</Notice>;
  return (
    <Page title={t("title")}>
      {data?.jobs.late ? <Notice tone="bad">{t("late", { count: data.jobs.late })}</Notice> : null}
      {data && !data.mail && <Notice tone="warn">{t("noMail")}</Notice>}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {counted.map((key) => (
          <div key={key} className="grid gap-1 rounded-xl border border-line bg-surface p-4">
            <dt className="text-[13px] text-muted">{t(key)}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {data ? count(data.counts[key]) : <Skeleton className="h-8 w-14" />}
            </dd>
          </div>
        ))}
      </dl>
      {data && (
        <Card className="p-5">
          <Pairs
            items={[
              { name: t("version"), value: <Code>{data.version}</Code> },
              { name: t("signUp"), value: t(data.signUp) },
              { name: t("database"), value: size(data.databaseBytes) },
              {
                name: t("work"),
                value: format.list([
                  t("waiting", { count: data.jobs.waiting }),
                  t("failed", { count: data.jobs.failed }),
                ]),
              },
            ]}
          />
        </Card>
      )}
    </Page>
  );
}
