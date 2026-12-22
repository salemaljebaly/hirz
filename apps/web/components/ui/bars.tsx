"use client";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "@/lib/cn";

export type Bar = { key: string; title: string; value: number };
const [wide, high] = [720, 180];

/** A round number at or above the highest value, so the lines behind the bars mean something. */
function ceilingOf(highest: number) {
  if (highest <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(highest));
  return [1, 2, 4, 5, 10].map((n) => n * step).find((n) => n >= highest)!;
}
/** A bar with round shoulders that stands flat on the line. */
function shape(x: number, y: number, width: number) {
  const r = Math.min(4, width / 2, high - y);
  return `M${x} ${high}V${y + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${high}z`;
}

/**
 * One amount for each step of time. It is one series, so it has one colour and
 * no legend. The same numbers are in a table for readers who do not see it.
 */
export function Bars({ label, unit, items }: { label: string; unit: (count: number) => string; items: Bar[] }) {
  const t = useTranslations("common");
  const format = useFormatter();
  const [at, setAt] = useState<number>();
  const count = (value: number) => format.number(value, { numberingSystem: "latn" });
  const ceiling = ceilingOf(Math.max(0, ...items.map((item) => item.value)));
  const slot = wide / items.length;
  const width = Math.min(24, Math.max(3, slot - 2));
  const chosen = at === undefined ? undefined : items[at];
  const every = Math.ceil(items.length / 6);
  return (
    <figure className="grid gap-2" dir="ltr">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <div
          aria-hidden
          className="flex h-45 flex-col justify-between text-end text-[12px] leading-none text-muted tabular-nums"
        >
          {[1, 0.5, 0].map((part) => (
            <span key={part}>{count(ceiling * part)}</span>
          ))}
        </div>
        <div className="relative">
          <svg
            viewBox={`0 0 ${wide} ${high}`}
            preserveAspectRatio="none"
            className="h-45 w-full overflow-visible"
            aria-hidden
            onPointerLeave={() => setAt(undefined)}
          >
            {[0, 0.5, 1].map((part) => (
              <line
                key={part}
                x1={0}
                x2={wide}
                y1={high * part}
                y2={high * part}
                vectorEffect="non-scaling-stroke"
                className="stroke-line"
              />
            ))}
            {items.map((item, index) => {
              const y = high - (item.value / ceiling) * high;
              return (
                <g key={item.key} onPointerEnter={() => setAt(index)}>
                  <rect x={index * slot} y={0} width={slot} height={high} className="fill-transparent" />
                  {item.value > 0 && (
                    <path
                      d={shape(index * slot + (slot - width) / 2, Math.min(y, high - 2), width)}
                      className={cn("fill-brand transition-opacity", at !== undefined && at !== index && "opacity-45")}
                    />
                  )}
                </g>
              );
            })}
          </svg>
          {chosen && at !== undefined && (
            <div
              className="popup pointer-events-none absolute -top-2 z-10 px-3 py-2 text-[13px] whitespace-nowrap"
              style={
                at < items.length / 2
                  ? { insetInlineStart: `${((at + 1) / items.length) * 100}%` }
                  : { insetInlineEnd: `${(1 - at / items.length) * 100}%` }
              }
            >
              <div className="font-semibold">{unit(chosen.value)}</div>
              <div className="text-muted">{chosen.title}</div>
            </div>
          )}
        </div>
        <div aria-hidden className="col-start-2 flex pt-1.5 text-[12px] text-muted">
          {items.map((item, index) => (
            <span key={item.key} className="relative h-4 min-w-0 grow basis-0">
              {index % every === 0 && index < items.length - every / 2 && (
                <span className={cn("absolute start-0 whitespace-nowrap", (index / every) % 2 && "max-sm:hidden")}>
                  {item.title}
                </span>
              )}
            </span>
          ))}
        </div>
      </div>
      <figcaption className="sr-only">{label}</figcaption>
      <details className="text-[13px]">
        <summary className="w-fit cursor-pointer text-muted hover:text-ink">{t("asTable")}</summary>
        <div className="mt-2 max-h-60 overflow-y-auto rounded-lg border border-line">
          <table className="w-full">
            <caption className="sr-only">{label}</caption>
            <tbody>
              {items.map((item) => (
                <tr key={item.key} className="border-b border-line last:border-0">
                  <th scope="row" className="px-3 py-1.5 text-start font-normal text-muted">
                    {item.title}
                  </th>
                  <td className="px-3 py-1.5 text-end tabular-nums">{count(item.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
