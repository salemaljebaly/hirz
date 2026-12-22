import { Button as Base } from "@base-ui/react/button";
import { LoaderCircle } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

const looks = {
  primary: "bg-strong text-on-strong hover:opacity-90",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-hover",
  ghost: "text-muted hover:bg-hover hover:text-ink",
  danger: "border border-bad/40 bg-surface text-bad hover:bg-bad-soft",
};
const sizes = { sm: "h-8 px-2.5 text-[13px]", md: "h-9 px-3.5", icon: "size-8 justify-center" };
export type ButtonProps = ComponentProps<typeof Base> & {
  look?: keyof typeof looks;
  size?: keyof typeof sizes;
  busy?: boolean;
  icon?: ReactNode;
};

export const buttonStyle = (look: keyof typeof looks = "secondary", size: keyof typeof sizes = "md") =>
  cn(
    "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-50",
    looks[look],
    sizes[size],
  );

export function Button({ look, size, busy, icon, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <Base
      {...rest}
      disabled={disabled || busy}
      focusableWhenDisabled={busy}
      aria-busy={busy || undefined}
      className={cn(buttonStyle(look, size), className as string)}
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </Base>
  );
}

/** A button that shows only an icon. Its name is for screen readers and the tooltip. */
export function IconButton({ label, ...rest }: Omit<ButtonProps, "size" | "children"> & { label: string }) {
  return <Button look="ghost" {...rest} size="icon" aria-label={label} title={label} />;
}
