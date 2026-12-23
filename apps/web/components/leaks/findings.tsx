"use client";
import { type Answer, contract, leakStates } from "@hirz/contracts";
import { ShieldCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Badge, Empty, type Tone } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { LeakDetails } from "./details";
import type { Repository } from "./repositories";

export type Leak = Answer<typeof contract.leaks.get>;
const tones: Record<Leak["state"], Tone> = { open: "bad", changed: "good", fine: "neutral" };
export const LeakState = ({ of }: { of: Leak }) => {
  const t = useTranslations("leaks");
  return <Badge tone={tones[of.state]}>{t(`is.${of.state}`)}</Badge>;
};

/** What was found, in the language of the person. A kind that belongs to one service keeps the name it has there. */
export function useLeakTitle() {
  const t = useTranslations("leaks.kinds");
  return ({ rule, title }: Pick<Leak, "rule" | "title">) => (t.has(rule as "key") ? t(rule as "key") : title);
}

export function Findings({
  repositories,
  only,
  onOnly,
}: {
  repositories: Repository[];
  only: string | undefined;
  onOnly: (id: string | undefined) => void;
}) {
  const t = useTranslations("leaks");
  const titleOf = useLeakTitle();
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<Leak["state"] | "all">("open");
  const asked = useSearchParams().get("leak") ?? undefined;
  const [shown, setShown] = useState(asked);
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(
    contract.leaks.list,
    {
      project: project.slug,
      query: { state, ...(wanted && { search: wanted }), ...(only && { repository: only }) },
    },
    15_000,
  );
  // The list of repositories hears first that something was found.
  const news = repositories.map(({ lastLookAt, open }) => `${lastLookAt}/${open}`).join();
  const before = useRef(news);
  useEffect(() => {
    if (before.current !== news) retry();
    before.current = news;
  }, [news, retry]);
  const waiting = repositories.some((one) => ["new", "reading"].includes(one.state) || (state === "open" && one.open));
  const narrowed = !!search || !!only || state !== "open";
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("search")} className="grow sm:max-w-xs" />
        <Select
          label={t("state")}
          value={state}
          onChange={setState}
          className="w-44"
          options={[...leakStates, "all" as const].map((value) => ({ value, label: t(`is.${value}`) }))}
        />
        {repositories.length > 1 && (
          <Select
            label={t("repository")}
            value={only ?? "any"}
            onChange={(value) => onOnly(value === "any" ? undefined : value)}
            className="w-56"
            options={[
              { value: "any", label: t("anyRepository") },
              ...repositories.map(({ id, name }) => ({ value: id, label: name })),
            ]}
          />
        )}
      </div>
      <Table<Leak>
        label={t("findings")}
        rows={rows as Leak[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        onRow={(row) => setShown(row.id)}
        empty={
          <Empty icon={<ShieldCheck />} title={t(narrowed ? "nothing" : waiting ? "reading" : "clean")}>
            {!narrowed && t(waiting ? "readingText" : "cleanText")}
          </Empty>
        }
        columns={[
          {
            key: "what",
            title: t("what"),
            className: "w-full",
            cell: (row) => (
              <span className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-start font-medium underline-offset-4 hover:underline"
                    onClick={() => setShown(row.id)}
                  >
                    <bdi>{row.secret?.name ?? row.name ?? titleOf(row)}</bdi>
                  </button>
                  {row.state !== "open" && <LeakState of={row} />}
                  {row.secret && <Badge tone="warn">{t("ours")}</Badge>}
                </span>
                <span className="text-[13px] break-all text-muted">
                  <bdi>{titleOf(row)}</bdi>
                  {" · "}
                  <bdi className="font-mono">{row.shown}</bdi>
                </span>
              </span>
            ),
          },
          {
            key: "where",
            title: t("where"),
            className: "min-w-52",
            cell: (row) => (
              <span className="grid gap-0.5">
                <bdi>{row.repository.name}</bdi>
                <bdi className="text-[13px] break-all text-muted">{`${row.path}:${row.line}`}</bdi>
              </span>
            ),
          },
          {
            key: "who",
            title: t("who"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <span className="grid gap-0.5">
                <bdi>{row.author}</bdi>
                <time className="text-[13px] text-muted" dateTime={row.committedAt} title={full(row.committedAt)}>
                  {ago(row.committedAt)}
                </time>
              </span>
            ),
          },
        ]}
      />
      {shown && <LeakDetails id={shown} onClose={() => setShown(undefined)} />}
    </>
  );
}
