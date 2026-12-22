"use client";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Field as Base } from "@base-ui/react/field";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { Check } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

export const control =
  "w-full rounded-lg border border-line-strong bg-surface px-3 text-ink placeholder:text-faint transition-colors hover:border-faint focus-visible:outline-2 focus-visible:-outline-offset-1 data-invalid:border-bad disabled:opacity-60";

export function Field({
  label,
  hint,
  error,
  children,
  className,
  optional,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | undefined;
  children: ReactNode;
  className?: string;
  optional?: string;
}) {
  return (
    <Base.Root invalid={!!error} className={cn("grid content-start gap-1.5", className)}>
      <Base.Label className="flex items-baseline gap-2 text-[13px] font-medium">
        {label}
        {optional && <span className="font-normal text-faint">{optional}</span>}
      </Base.Label>
      {children}
      {error ? (
        <Base.Error match className="text-[13px] text-bad">
          {error}
        </Base.Error>
      ) : (
        hint && <Base.Description className="text-[13px] text-muted">{hint}</Base.Description>
      )}
    </Base.Root>
  );
}
export function Input({ className, ...rest }: ComponentProps<typeof Base.Control>) {
  return <Base.Control {...rest} className={cn(control, "h-9", className as string)} />;
}
export function Textarea({ className, ...rest }: ComponentProps<"textarea">) {
  return <Base.Control render={<textarea {...rest} />} className={cn(control, "min-h-20 py-2", className)} />;
}
export function Checkbox({
  label,
  className,
  ...rest
}: Omit<ComponentProps<typeof BaseCheckbox.Root>, "children"> & { label?: ReactNode }) {
  const box = (
    <BaseCheckbox.Root
      {...rest}
      className="grid size-4 shrink-0 place-items-center rounded border border-line-strong bg-surface data-checked:border-strong data-checked:bg-strong data-indeterminate:bg-strong"
    >
      <BaseCheckbox.Indicator className="text-on-strong">
        <Check className="size-3" strokeWidth={3} aria-hidden />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (!label) return box;
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the checkbox inside
    <label className={cn("flex items-start gap-2.5 [&>span:first-child]:mt-0.5", className as string)}>
      {box}
      <span>{label}</span>
    </label>
  );
}
export function Toggle({
  label,
  hint,
  ...rest
}: Omit<ComponentProps<typeof BaseSwitch.Root>, "children"> & {
  label: ReactNode;
  hint?: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the switch inside
    <label className="flex items-center justify-between gap-6">
      <span className="grid gap-0.5">
        <span className="font-medium">{label}</span>
        {hint && <span className="text-[13px] text-muted">{hint}</span>}
      </span>
      <BaseSwitch.Root
        {...rest}
        className="flex h-5 w-9 shrink-0 rounded-full bg-line-strong p-0.5 transition-colors data-checked:bg-good data-disabled:opacity-50"
      >
        <BaseSwitch.Thumb className="size-4 rounded-full bg-surface shadow-sm transition-transform data-checked:translate-x-4 rtl:data-checked:-translate-x-4" />
      </BaseSwitch.Root>
    </label>
  );
}
