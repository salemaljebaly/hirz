"use client";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  label: string;
  tabs: { value: T; title: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  children?: ReactNode;
}) {
  return (
    <>
      <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={tab.value === value}
            onClick={() => onChange(tab.value)}
            className={cn(
              "flex items-center gap-1.5 border-b-2 px-3 pb-2.5 font-medium whitespace-nowrap",
              tab.value === value ? "border-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {tab.title}
          </button>
        ))}
      </div>
      {children}
    </>
  );
}
