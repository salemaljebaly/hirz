"use client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Tabs } from "@/components/ui/tabs";
import { commandOf, curlOf, type Shape, type Values } from "@/lib/docs/request";
import { Sample } from "../sample";

const readable = (json: string) => {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
};

/** Fill in the fields of a route, and copy the request as it is sent. Nothing is sent from here. */
export function RequestBuilder({ shape }: { shape: Shape }) {
  const t = useTranslations("docs.request");
  const [values, setValues] = useState<Values>({});
  const [body, setBody] = useState(shape.body ?? "");
  const [as, setAs] = useState<"curl" | "hirz">("curl");
  return (
    <details className="rounded-xl border border-line bg-surface">
      <summary className="cursor-pointer rounded-xl px-4 py-2.5 font-medium hover:bg-hover">{t("title")}</summary>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t border-line p-4">
        {shape.parts.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {shape.parts.map(({ name, needed }) => (
              <Field key={name} label={<span dir="ltr">{name}</span>} optional={needed ? undefined : t("optional")}>
                <Input
                  dir="ltr"
                  value={values[name] ?? ""}
                  onChange={(e) => setValues((now) => ({ ...now, [name]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
        )}
        {shape.body !== undefined && (
          <Field label={t("body")} error={readable(body) ? undefined : t("notJson")}>
            <Textarea
              dir="ltr"
              spellCheck={false}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="min-h-32 font-mono text-[13px]"
            />
          </Field>
        )}
        <Tabs
          label={t("as")}
          tabs={[
            { value: "curl", title: "curl" },
            { value: "hirz", title: t("commandLine") },
          ]}
          value={as}
          onChange={setAs}
        >
          <Sample text={(as === "curl" ? curlOf : commandOf)(shape, values, body)} language="sh" />
        </Tabs>
        <p className="text-[13px] text-muted">{t("notSent")}</p>
      </div>
    </details>
  );
}
