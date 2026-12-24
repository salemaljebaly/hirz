"use client";
import { cn } from "@/lib/cn";

/**
 * A switch that is drawn on the server. The one of the dashboard brings a hidden field with a style of its own, which
 * the content security policy refuses in a page that comes finished.
 */
export function Switch({
  label,
  hint,
  on,
  onChange,
}: {
  label: string;
  hint?: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="flex w-full items-center justify-between gap-6 text-start"
    >
      <span className="grid gap-0.5">
        <span className="font-medium">{label}</span>
        {hint && <span className="text-[13px] text-muted">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={cn("flex h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors", on ? "bg-good" : "bg-line-strong")}
      >
        <span
          className={cn(
            "size-4 rounded-full bg-surface shadow-sm transition-transform",
            on && "translate-x-4 rtl:-translate-x-4",
          )}
        />
      </span>
    </button>
  );
}
