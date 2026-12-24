"use client";
import { type ReactNode, useEffect, useState } from "react";
import { Tabs } from "@/components/ui/tabs";

const key = "hirz-docs-tab";
export type Tab = { title: string; anchor: string; content: ReactNode };

/** Parts of a page that say the same for different readers. The choice is kept, and a link to a heading opens its tab. */
export function Tabbed({ label, tabs }: { label: string; tabs: Tab[] }) {
  const [open, setOpen] = useState(tabs[0]!.anchor);
  useEffect(() => {
    const known = (anchor: string | null) => tabs.some((one) => one.anchor === anchor) && setOpen(anchor!);
    const follow = () => {
      if (known(location.hash.slice(1))) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    };
    known(localStorage.getItem(key));
    follow();
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, [tabs]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-xl border border-line bg-surface p-4">
      <Tabs
        label={label}
        tabs={tabs.map(({ title, anchor }) => ({ value: anchor, title }))}
        value={open}
        onChange={(anchor) => {
          setOpen(anchor);
          localStorage.setItem(key, anchor);
        }}
      />
      {tabs.map(({ title, anchor, content }) => (
        <section
          key={anchor}
          id={anchor}
          role="tabpanel"
          aria-label={title}
          hidden={anchor !== open}
          className="scroll-mt-32 space-y-4"
        >
          {content}
        </section>
      ))}
    </div>
  );
}
