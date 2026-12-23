"use client";
import { useFormatter } from "next-intl";
import { Select } from "./select";

const units = [
  ["day", 86_400],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
] as const;

/** "2 hours", in the language of the person. */
export function useLasts() {
  const format = useFormatter();
  return (seconds: number) => {
    const [unit, size] = units.find(([, size]) => seconds >= size && seconds % size === 0) ?? units[3];
    return format.number(seconds / size, { style: "unit", unit, unitDisplay: "long", numberingSystem: "latn" });
  };
}

/** One of a few usual times. A time that somebody set elsewhere stays among them. */
export function DurationSelect({
  label,
  value,
  onChange,
  choices,
  zero,
}: {
  label: string;
  value: number;
  onChange: (seconds: number) => void;
  choices: readonly number[];
  /** What no time at all means here. */
  zero?: string;
}) {
  const lasts = useLasts();
  const all = [...new Set([...choices, value])].sort((a, b) => a - b);
  return (
    <Select
      label={label}
      value={String(value)}
      onChange={(next) => onChange(Number(next))}
      options={all.map((one) => ({ value: String(one), label: one ? lasts(one) : zero }))}
    />
  );
}
