"use client";
import { FormatError } from "@hirz/formats";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Field, Textarea } from "@/components/ui/field";
import { elsewhere, type Filled, fillReferences } from "@/lib/docs/references";
import { Mono } from "../elements";
import { Try } from "./frame";

const beginning = [
  "DB_PASSWORD=a-long-password",
  "DATABASE_URL=postgres://app:${DB_PASSWORD}@db.internal/shop",
  "API_URL=${staging.shared.API_URL}/v1",
  "PRICE=$${NOT_A_REFERENCE}",
].join("\n");

/** A folder with secrets that refer to each other, and what a program would get. */
export function References() {
  const t = useTranslations("docs.references");
  const [text, setText] = useState(beginning);
  const { result, error } = useMemo((): { result: Filled[]; error?: string } => {
    try {
      return { result: fillReferences(text, elsewhere) };
    } catch (problem) {
      if (!(problem instanceof FormatError)) throw problem;
      return { result: [], error: t("notReadable") };
    }
  }, [text, t]);
  return (
    <Try title={t("title")} about={t("about")}>
      <div className="grid gap-4 lg:grid-cols-2">
        <Field
          label={t("folder")}
          hint={t.rich("also", { name: () => <Mono>staging.shared.API_URL</Mono> })}
          error={error}
        >
          <Textarea
            dir="ltr"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="min-h-44 font-mono text-[13px]"
          />
        </Field>
        <div className="grid min-w-0 content-start gap-1.5">
          <p className="text-[13px] font-medium">{t("gets")}</p>
          <dl className="grid gap-2 rounded-lg bg-sunken p-3" aria-live="polite">
            {result.map((one) => (
              <div key={one.name} className="grid min-w-0">
                <dt dir="ltr" className="text-start font-mono text-[12px] text-muted">
                  {one.name}
                </dt>
                {"value" in one ? (
                  <dd dir="ltr" className="text-start font-mono text-[13px] break-all">
                    <code>{one.value}</code>
                  </dd>
                ) : (
                  <dd className="text-[13px] text-bad">{t.rich(one.problem, { name: () => <Mono>{one.of}</Mono> })}</dd>
                )}
              </div>
            ))}
          </dl>
        </div>
      </div>
    </Try>
  );
}
