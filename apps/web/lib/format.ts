"use client";
import { useFormatter, useNow } from "next-intl";

/** Dates in both languages use Western digits, the way codes and versions are read. */
export function useDates() {
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return {
    ago: (value: string) => {
      const date = new Date(value);
      return Math.abs(now.getTime() - date.getTime()) < 45_000
        ? format.relativeTime(date, { now: date, unit: "second" })
        : format.relativeTime(date, now);
    },
    day: (value: string) => format.dateTime(new Date(value), { dateStyle: "medium", numberingSystem: "latn" }),
    full: (value: string) =>
      format.dateTime(new Date(value), {
        dateStyle: "medium",
        timeStyle: "medium",
        numberingSystem: "latn",
      }),
  };
}
