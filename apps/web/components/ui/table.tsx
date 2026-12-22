"use client";
import { ChevronDown, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Button } from "./button";
import { control } from "./field";
import { Skeleton } from "./parts";

export type Column<T> = {
  key: string;
  title: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  end?: boolean;
};

/** The column that takes the room that is left still needs some on a phone, where the table scrolls instead. */
const wide = <T,>({ className }: Column<T>) => className?.includes("w-full") && "min-w-44";

/**
 * Every list of records. It has the same waiting, empty and failed states
 * everywhere, and asks for the next page instead of holding thousands of rows.
 */
export function Table<T>({
  label,
  columns,
  rows,
  rowKey,
  empty,
  loading,
  error,
  onRetry,
  more,
  loadingMore,
  onMore,
  onRow,
}: {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  empty: ReactNode;
  loading?: boolean;
  error?: string | undefined;
  onRetry?: () => void;
  more?: boolean;
  loadingMore?: boolean;
  onMore?: () => void;
  onRow?: (row: T) => void;
}) {
  const t = useTranslations("common");
  if (error) {
    return (
      <div
        role="alert"
        className="grid justify-items-center gap-3 rounded-xl border border-line bg-surface px-6 py-12 text-center"
      >
        <p>{error}</p>
        {onRetry && <Button onClick={onRetry}>{t("tryAgain")}</Button>}
      </div>
    );
  }
  if (!loading && !rows.length) return empty;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <div
        className="relative overflow-x-auto rounded-xl border border-line bg-surface"
        aria-busy={loading || undefined}
      >
        <table className="w-full border-collapse text-start">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr className="border-b border-line">
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(
                    "px-4 py-2.5 text-start text-[12px] font-medium whitespace-nowrap text-muted",
                    column.end && "text-end",
                  )}
                >
                  {column.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading
              ? [0, 1, 2, 3].map((n) => (
                  <tr key={n} className="border-b border-line last:border-0">
                    {columns.map((column) => (
                      <td key={column.key} className="px-4 py-3">
                        <Skeleton className="h-4 w-24" />
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((row) => (
                  <tr
                    key={rowKey(row)}
                    {...(onRow && { onClick: () => onRow(row) })}
                    className={cn("border-b border-line last:border-0 hover:bg-sunken/60", onRow && "cursor-pointer")}
                  >
                    {columns.map((column) => (
                      <td
                        key={column.key}
                        className={cn(
                          "px-4 py-2.5 align-middle",
                          column.end && "text-end",
                          column.className,
                          wide(column),
                        )}
                      >
                        {column.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {more && (
        <Button
          className="justify-self-center"
          size="sm"
          look="ghost"
          {...(loadingMore !== undefined && { busy: loadingMore })}
          onClick={onMore}
          icon={<ChevronDown className="size-4" />}
        >
          {t("showMore")}
        </Button>
      )}
    </div>
  );
}

export function SearchBox({
  value,
  onChange,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  className?: string;
}) {
  return (
    <div className={cn("relative min-w-56", className)}>
      <Search className="pointer-events-none absolute start-3 top-2.5 size-4 text-faint" aria-hidden />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className={cn(control, "h-9 ps-9")}
      />
    </div>
  );
}
