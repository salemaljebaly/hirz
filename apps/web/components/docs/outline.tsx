"use client";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

/** The headings of a page beside it. The one that is read now stands out. */
export function Outline({ label, parts }: { label: string; parts: { title: string; anchor: string }[] }) {
  const [now, setNow] = useState<string>();
  useEffect(() => {
    const look = () => {
      const passed = parts.filter(({ anchor }) => {
        const top = document.getElementById(anchor)?.getBoundingClientRect().top;
        return top !== undefined && top < 140;
      });
      setNow((passed.at(-1) ?? parts[0])?.anchor);
    };
    look();
    addEventListener("scroll", look, { passive: true });
    return () => removeEventListener("scroll", look);
  }, [parts]);
  return (
    <nav aria-label={label} className="grid">
      <h2 className="pb-2 font-semibold">{label}</h2>
      {parts.map(({ title, anchor }) => (
        <a
          key={anchor}
          href={`#${anchor}`}
          aria-current={anchor === now ? "location" : undefined}
          className={cn(
            "border-s-2 py-1 ps-3 transition-colors hover:text-ink",
            anchor === now ? "border-brand text-ink" : "border-line text-muted",
          )}
        >
          <bdi>{title}</bdi>
        </a>
      ))}
    </nav>
  );
}
