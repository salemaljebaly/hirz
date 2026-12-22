import type { ReactNode } from "react";
import { Card } from "./parts";

/** One thing in a short list of things that are set up once: what it is, how it is doing, what can be done. */
export const RecordCard = ({
  title,
  badges,
  text,
  actions,
  children,
}: {
  title: ReactNode;
  badges?: ReactNode;
  text?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) => (
  <Card className="grid gap-3 p-4">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="grid min-w-0 grow gap-0.5">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {title}
          {badges}
        </span>
        {text && <span className="text-[13px] text-muted">{text}</span>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
    {children}
  </Card>
);
/** Names and values that are typed somewhere else, each with a button that copies it. */
export const Pairs = ({ items }: { items: { name: ReactNode; value: ReactNode }[] }) => (
  <dl className="grid gap-3">
    {items.map((item, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the list does not change its order
      <div key={index} className="grid gap-1">
        <dt className="text-[13px] text-muted">{item.name}</dt>
        <dd className="min-w-0">{item.value}</dd>
      </div>
    ))}
  </dl>
);
