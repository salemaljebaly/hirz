"use client";
import { Menu as Base } from "@base-ui/react/menu";
import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Menu({
  trigger,
  children,
  align = "end",
}: {
  trigger: ReactElement;
  children: ReactNode;
  align?: "start" | "end";
}) {
  return (
    <Base.Root>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner sideOffset={6} align={align} className="z-50">
          <Base.Popup className="popup min-w-44 p-1 outline-none">{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
const item =
  "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-start outline-none data-highlighted:bg-hover data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-muted";
export function MenuItem({
  children,
  onSelect,
  danger,
  icon,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  icon?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <Base.Item
      onClick={onSelect}
      {...(disabled && { disabled })}
      className={cn(item, danger && "text-bad [&_svg]:text-bad")}
    >
      {icon}
      {children}
    </Base.Item>
  );
}
export function MenuLink({ children, link, icon }: { children: ReactNode; link: ReactElement; icon?: ReactNode }) {
  return (
    <Base.LinkItem render={link} className={item}>
      {icon}
      {children}
    </Base.LinkItem>
  );
}
export const MenuSeparator = () => <Base.Separator className="mx-1 my-1 h-px bg-line" />;
export const MenuTitle = ({ children }: { children: ReactNode }) => (
  <div className="px-2.5 pt-1.5 pb-1 text-[12px] text-muted">{children}</div>
);
