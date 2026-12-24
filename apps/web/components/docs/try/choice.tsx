"use client";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** One of a few, all in sight. */
export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; title: ReactNode; icon?: ReactNode }[];
  value: T | undefined;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="pb-1.5 text-[13px] font-medium">{label}</legend>
      {options.map((one) => (
        <button
          key={one.value}
          type="button"
          aria-pressed={one.value === value}
          onClick={() => onChange(one.value)}
          className={cn(
            "flex min-h-9 items-center gap-2 rounded-lg border px-3 py-1.5 text-start transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
            one.value === value
              ? "border-brand bg-brand-soft text-ink [&_svg]:text-brand"
              : "border-line-strong bg-surface text-muted hover:bg-hover hover:text-ink",
          )}
        >
          {one.icon}
          {one.title}
        </button>
      ))}
    </fieldset>
  );
}
