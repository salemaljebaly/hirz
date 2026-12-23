import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { Alert } from "./alert";

const tones = {
  neutral: "bg-sunken text-muted",
  good: "bg-good-soft text-good",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  info: "bg-info-soft text-info",
  brand: "bg-brand-soft text-brand",
};
export type Tone = keyof typeof tones;
export const Badge = ({
  tone = "neutral",
  children,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) => (
  <span
    className={cn(
      "inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium whitespace-nowrap",
      tones[tone],
      className,
    )}
  >
    {children}
  </span>
);

export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <section className={cn("rounded-xl border border-line bg-surface", className)}>{children}</section>
);

/** One setting: words at the start, the control at the end, an action below. */
export const Setting = ({
  title,
  description,
  children,
  footer,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) => (
  <Card>
    <div className="grid gap-4 p-5">
      <div className="grid gap-1">
        <h2 className="font-semibold">{title}</h2>
        {description && <p className="max-w-prose text-muted">{description}</p>}
      </div>
      {children}
    </div>
    {footer && (
      <footer className="flex items-center justify-end gap-2 rounded-b-xl border-t border-line bg-sunken px-5 py-3">
        {footer}
      </footer>
    )}
  </Card>
);

export const Page = ({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) => (
  <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="grid gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="max-w-prose text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
    {children}
  </div>
);

export const Empty = ({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) => (
  <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-line-strong px-6 py-14 text-center">
    {icon && (
      <div className="mb-1 grid size-10 place-items-center rounded-full bg-sunken text-muted [&_svg]:size-5">
        {icon}
      </div>
    )}
    <h2 className="font-semibold">{title}</h2>
    {children && <div className="max-w-md text-muted">{children}</div>}
    {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
  </div>
);

export const Skeleton = ({ className }: { className?: string }) => (
  <div aria-hidden className={cn("animate-pulse rounded-md bg-hover", className)} />
);

export function Notice({ tone = "info", children, action }: { tone?: Tone; children: ReactNode; action?: ReactNode }) {
  const className = cn("flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3", tones[tone]);
  const inside = (
    <>
      <div>{children}</div>
      {action}
    </>
  );
  if (tone === "bad") return <Alert className={className}>{inside}</Alert>;
  return (
    <div role="status" className={className}>
      {inside}
    </div>
  );
}

/** Names, tokens and commands read left to right, also inside Arabic. */
export const Code = ({ children, className }: { children: ReactNode; className?: string }) => (
  <code dir="ltr" className={cn("font-mono text-[13px]", className)}>
    {children}
  </code>
);
