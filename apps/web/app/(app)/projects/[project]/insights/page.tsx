"use client";
import { contract, type InsightPlace } from "@hirz/contracts";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Bars } from "@/components/ui/bars";
import { Empty, Page, Setting, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useApi, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

export default function InsightsPage() {
  const t = useTranslations("insights");
  const text = useErrorText();
  const project = useProject();
  const format = useFormatter();
  const { ago } = useDates();
  const [staleDays, setStaleDays] = useState("90");
  const { data, error } = useApi(
    contract.insights.project,
    { project: project.slug, query: { staleDays: Number(staleDays) } },
    { keep: true },
  );
  if (error && !data) return <Empty title={text(error)} />;
  const number = (value: number) => format.number(value, { numberingSystem: "latn" });
  const dayName = (day: string) =>
    format.dateTime(new Date(`${day}T12:00:00Z`), {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      numberingSystem: "latn",
    });
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        <Select
          label={t("oldAfter")}
          className="w-52"
          value={staleDays}
          onChange={setStaleDays}
          options={["30", "90", "180", "365"].map((days) => ({ value: days, label: t("oldAfterDays", { days }) }))}
        />
      }
    >
      {!data ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile name={t("secrets")} value={number(data.secrets)} />
            <Tile name={t("stale")} value={number(data.stale.count)} />
            <Tile name={t("neverRead")} value={number(data.neverRead.count)} />
            <Tile name={t("repeated")} value={number(data.repeated.secrets)} />
          </dl>
          <Setting title={t("reads")} description={t("readsText")}>
            {data.volume.some((day) => day.reads) ? (
              <Bars
                label={t("reads")}
                unit={(count) => t("readCount", { count })}
                items={data.volume.map(({ day, reads }) => ({ key: day, title: dayName(day), value: reads }))}
              />
            ) : (
              <p className="text-muted">{t("noReads")}</p>
            )}
          </Setting>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-2">
            <Places
              title={t("stale")}
              text={t("staleText")}
              count={data.stale.count}
              items={data.stale.items}
              says={(place) => t("changed", { when: ago(place.changedAt) })}
            />
            <Places
              title={t("neverRead")}
              text={t("neverReadText")}
              count={data.neverRead.count}
              items={data.neverRead.items}
              says={(place) => t("changed", { when: ago(place.changedAt) })}
            />
            <Setting title={t("repeated")} description={t("repeatedText")}>
              {data.repeated.items.length ? (
                <ul className="grid grid-cols-[minmax(0,1fr)] gap-3">
                  {data.repeated.items.map((places) => (
                    <li key={places[0]!.id} className="rounded-lg border border-line px-3 py-2">
                      <p className="mb-1 text-[13px] text-muted">{t("samePlaces", { count: places.length })}</p>
                      <ul className="grid grid-cols-[minmax(0,1fr)] gap-1">
                        {places.map((place) => (
                          <li key={place.id}>
                            <PlaceLink place={place} />
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              ) : (
                <Fine>{t("noRepeated")}</Fine>
              )}
            </Setting>
            <Setting title={t("readers")} description={t("readersText")}>
              {data.readers.length ? (
                <ol className="divide-y divide-line">
                  {data.readers.map((reader) => (
                    <li key={reader.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 truncate">{reader.name}</span>
                      <span className="text-[13px] whitespace-nowrap text-muted">
                        {t("readCount", { count: reader.reads })}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <Fine>{t("noReads")}</Fine>
              )}
            </Setting>
          </div>
        </>
      )}
    </Page>
  );
}

const Tile = ({ name, value }: { name: string; value: string }) => (
  <div className="grid gap-1 rounded-xl border border-line bg-surface p-4">
    <dt className="text-[13px] text-muted">{name}</dt>
    <dd className="text-2xl font-semibold">{value}</dd>
  </div>
);
const Fine = ({ children }: { children: ReactNode }) => <p className="text-muted">{children}</p>;

function PlaceLink({ place }: { place: InsightPlace }) {
  const project = useProject();
  const query = new URLSearchParams({ environment: place.environment, path: place.path, find: place.name });
  return (
    <Link
      href={`/projects/${project.slug}?${query}`}
      className="block truncate font-mono text-[13px] underline-offset-4 hover:underline"
    >
      <bdi dir="ltr">
        <span className="text-muted">
          {place.environment}
          {place.path === "/" ? "/" : `${place.path}/`}
        </span>
        {place.name}
      </bdi>
    </Link>
  );
}

const few = 8;
function Places({
  title,
  text,
  count,
  items,
  says,
}: {
  title: string;
  text: string;
  count: number;
  items: InsightPlace[];
  says: (place: InsightPlace) => string;
}) {
  const t = useTranslations("insights");
  const common = useTranslations("common");
  const [all, setAll] = useState(false);
  return (
    <Setting title={title} description={text}>
      {items.length ? (
        <>
          <ul className="grid gap-2">
            {(all ? items : items.slice(0, few)).map((place) => (
              <li key={place.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <PlaceLink place={place} />
                <span className="text-[13px] whitespace-nowrap text-muted">{says(place)}</span>
              </li>
            ))}
          </ul>
          {!all && items.length > few && (
            <button
              type="button"
              className="justify-self-start text-[13px] underline underline-offset-4"
              onClick={() => setAll(true)}
            >
              {common("showMore")}
            </button>
          )}
          {all && count > items.length && (
            <p className="text-[13px] text-muted">{t("firstOnes", { shown: items.length, count })}</p>
          )}
        </>
      ) : (
        <Fine>{t("nothingHere")}</Fine>
      )}
    </Setting>
  );
}
