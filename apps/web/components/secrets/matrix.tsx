"use client";
import { type Answer, contract } from "@hirz/contracts";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { KeyRound, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/field";
import { Empty, Skeleton } from "@/components/ui/parts";
import { SearchBox } from "@/components/ui/table";
import { call, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useProject } from "@/lib/project";
import { AddSecrets } from "./add";
import { usePlace } from "./place";

type Row = Answer<typeof contract.folders.compare>["items"][number];
const rowHeight = 41;

/**
 * Names down, environments across. It shows what is missing and what differs,
 * and never asks for a value. Only the rows on the screen are drawn.
 */
export function Matrix({ onAdd }: { onAdd: () => void }) {
  const t = useTranslations("secrets");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { path, go } = usePlace();
  const [search, setSearch] = useState("");
  const [different, setDifferent] = useState(false);
  const [missing, setMissing] = useState<{ name: string; environment: string }>();
  const wanted = useDeferredValue(search.trim());
  const pages = useInfiniteQuery({
    queryKey: [contract.folders.compare.path, project.slug, path, wanted, different],
    queryFn: ({ pageParam, signal }) =>
      call(
        contract.folders.compare,
        {
          project: project.slug,
          query: { path, limit: 500, search: wanted, different, after: pageParam },
        },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
  });
  const rows = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const frame = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: total,
    getScrollElement: () => frame.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  const visible = virtual.getVirtualItems();
  const last = visible.at(-1)?.index ?? 0;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  useEffect(() => {
    if (last > rows.length - 150 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [last, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const environments = project.environments;
  const grid = {
    gridTemplateColumns: `minmax(13rem,1.6fr) repeat(${environments.length}, minmax(6.5rem,1fr))`,
  };
  if (pages.error && !pages.data)
    return (
      <Empty title={text(pages.error)} action={<Button onClick={() => pages.refetch()}>{common("tryAgain")}</Button>} />
    );
  const filtered = !!wanted || different;
  if (!pages.isPending && !total && !filtered) {
    return (
      <Empty
        icon={<KeyRound />}
        title={t("emptyTitle")}
        action={
          project.can("secrets.write") && (
            <Button look="primary" icon={<Plus className="size-4" />} onClick={onAdd}>
              {t("add.button")}
            </Button>
          )
        }
      >
        {t("emptyText")}
      </Empty>
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <SearchBox value={search} onChange={setSearch} label={t("searchNames")} className="grow sm:max-w-xs" />
        <Checkbox label={t("onlyDifferent")} checked={different} onCheckedChange={setDifferent} />
        <span className="ms-auto text-[13px] text-muted" role="status">
          {pages.isPending ? "" : t("count", { count: total })}
        </span>
      </div>
      {!pages.isPending && !total ? (
        <Empty title={t("noMatch")} />
      ) : (
        <div
          ref={frame}
          role="table"
          aria-label={t("matrixLabel")}
          aria-rowcount={total + 1}
          aria-colcount={environments.length + 1}
          className="max-h-[70vh] overflow-auto rounded-xl border border-line bg-surface"
        >
          <div className="min-w-max">
            <div
              role="row"
              aria-rowindex={1}
              style={grid}
              className="sticky top-0 z-10 grid border-b border-line bg-surface"
            >
              <div
                role="columnheader"
                className="sticky start-0 bg-surface px-4 py-2.5 text-[12px] font-medium text-muted"
              >
                {common("name")}
              </div>
              {environments.map((e) => (
                <div key={e.id} role="columnheader" className="px-3 py-2.5 text-[12px] font-medium text-muted">
                  {e.name}
                </div>
              ))}
            </div>
            {pages.isPending ? (
              [0, 1, 2, 3, 4].map((n) => (
                <div key={n} className="border-b border-line px-4 py-3">
                  <Skeleton className="h-4 w-40" />
                </div>
              ))
            ) : (
              <div className="relative" style={{ height: virtual.getTotalSize() }}>
                {visible.map(({ index, start }) => {
                  const row = rows[index];
                  return (
                    <div
                      key={index}
                      role="row"
                      aria-rowindex={index + 2}
                      style={{ ...grid, height: rowHeight, transform: `translateY(${start}px)` }}
                      className="absolute inset-x-0 grid items-center border-b border-line hover:bg-sunken/60"
                    >
                      <div
                        role="rowheader"
                        dir="ltr"
                        className="sticky start-0 truncate bg-surface px-4 font-mono text-[13px] rtl:text-right"
                        title={row?.name}
                      >
                        {row ? row.name : <Skeleton className="h-4 w-40" />}
                      </div>
                      {row &&
                        environments.map((e) => (
                          <div key={e.id} role="cell" className="px-1">
                            <Cell
                              cell={row.environments.find((c) => c.environment === e.slug)}
                              different={row.different}
                              label={`${row.name}, ${e.name}`}
                              onOpen={(state) =>
                                state === "missing" && project.can("secrets.write")
                                  ? setMissing({ name: row.name, environment: e.slug })
                                  : go({ environment: e.slug, find: row.name })
                              }
                            />
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {different && total > 0 && <p className="text-[13px] text-muted">{t("letters")}</p>}
      {missing && <AddSecrets onClose={() => setMissing(undefined)} start={missing} />}
    </div>
  );
}

function Cell({
  cell,
  different,
  label,
  onOpen,
}: {
  cell: Row["environments"][number] | undefined;
  different: boolean;
  label: string;
  onOpen: (state: string) => void;
}) {
  const t = useTranslations("secrets.states");
  const state = cell?.state ?? "missing";
  const letter = different && cell?.group ? String.fromCharCode(64 + cell.group) : null;
  return (
    <button
      type="button"
      onClick={() => onOpen(state)}
      aria-label={`${label}: ${t(state)}${letter ? ` ${letter}` : ""}`}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] hover:bg-hover",
        state === "missing" ? "text-warn" : state === "empty" ? "text-muted italic" : "text-muted",
      )}
    >
      {state === "set" || state === "imported" ? (
        <>
          <span aria-hidden className="tracking-widest">
            ••••
          </span>
          {letter && <span className="rounded bg-sunken px-1 font-mono text-[11px] text-ink">{letter}</span>}
          {state === "imported" && <span className="text-[12px]">{t("imported")}</span>}
        </>
      ) : (
        t(state)
      )}
    </button>
  );
}
