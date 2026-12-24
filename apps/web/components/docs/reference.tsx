import { type AnyContract, contract, file, type Route } from "@hirz/contracts";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { Badge } from "@/components/ui/parts";
import type { Shape } from "@/lib/docs/request";
import { Grid, Heading, Mono } from "./elements";
import { RequestBuilder } from "./try/request";

type Schema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  required?: string[];
  description?: string;
  default?: unknown;
  maxLength?: number;
  "x-secret"?: boolean;
};
const schemaOf = (type: z.ZodType, io: "input" | "output") =>
  z.toJSONSchema(type, { io, unrepresentable: "any" }) as Schema;

const choices = (schema: Schema) => schema.anyOf ?? schema.oneOf;
function typeOf(schema: Schema): string {
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((one) => JSON.stringify(one)).join(" | ");
  const several = choices(schema);
  if (several) return [...new Set(several.map(typeOf))].join(" | ");
  if (schema.items) return `${typeOf(schema.items)}[]`;
  return [schema.type ?? "any"].flat().join(" | ");
}
type Field = { name: string; type: string; needed: boolean; about: string };
/** The fields of an object and of what is in it, as one list with dots. */
function fieldsOf(schema: Schema, before = "", depth = 0): Field[] {
  const inside = (one: Schema): Schema | undefined => {
    const found = one.items ?? one;
    return found.properties ? found : choices(found)?.map(inside).find(Boolean);
  };
  return Object.entries(schema.properties ?? {}).flatMap(([name, one]) => {
    const below = depth < 2 && inside(one);
    const path = `${before}${name}`;
    const about = [one.description, one.default !== undefined && `Default: ${JSON.stringify(one.default)}`];
    return [
      {
        name: path,
        type: typeOf(one),
        needed: !!schema.required?.includes(name) && one.default === undefined,
        about: about.filter(Boolean).join(" "),
      },
      ...(below ? fieldsOf(below, `${path}${typeOf(one).endsWith("[]") ? "[]" : ""}.`, depth + 1) : []),
    ];
  });
}
export const areas = Object.keys(contract);
export const routesOf = (area: string): [string, Route][] =>
  areas.includes(area) ? Object.entries((contract as AnyContract)[area]!) : [];

/** A body with every field that has to be there, to begin with. */
function bodyOf(schema: Schema): unknown {
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const several = choices(schema);
  if (several) return bodyOf(several[0]!);
  if (schema.properties) {
    const needed = Object.entries(schema.properties).filter(([name]) => schema.required?.includes(name));
    return Object.fromEntries(needed.map(([name, one]) => [name, bodyOf(one)]));
  }
  const type = [schema.type].flat()[0];
  if (type === "array") return schema.items ? [bodyOf(schema.items)] : [];
  return { object: {}, boolean: false, number: 0, integer: 0, null: null }[type as "object"] ?? "…";
}

async function Fields({ title, fields }: { title: string; fields: Field[] }) {
  const t = await getTranslations("docs");
  if (!fields.length) return null;
  return (
    <div className="grid gap-1.5">
      <h3 className="text-[13px] font-medium text-muted">{title}</h3>
      <Grid
        head={[t("field"), t("type_"), t("about")]}
        rows={fields.map(({ name, type, needed, about }) => [
          <span key="name" className="whitespace-nowrap">
            <Mono>{name}</Mono>
            {needed && <span className="ps-1.5 text-[12px] text-brand">{t("needed")}</span>}
          </span>,
          <span key="type" className="font-mono text-[12px] text-muted">
            {type}
          </span>,
          about,
        ])}
      />
    </div>
  );
}

/** One area of the API, made from the same objects as the server itself. */
export async function Reference({ area }: { area: string }) {
  const t = await getTranslations("docs");
  return routesOf(area).map(([name, route]) => {
    const places = [...route.path.matchAll(/\{(\w+)\}/g)].map(([, key]) => ({
      name: key!,
      type: "string",
      needed: true,
      about: t("inPath"),
    }));
    const query = fieldsOf(schemaOf(z.object(route.query ?? {}), "input"));
    const shape: Shape = {
      id: `${area}.${name}`,
      method: route.method,
      path: route.path,
      parts: [
        ...places.map(({ name }) => ({ name, in: "path" as const, needed: true })),
        ...query
          .filter(({ name }) => !name.includes("."))
          .map(({ name, needed }) => ({ name, in: "query" as const, needed })),
      ],
      ...(route.body && { body: JSON.stringify(bodyOf(schemaOf(route.body, "input")), null, 2) }),
    };
    const body = route.body ? fieldsOf(schemaOf(route.body, "input")) : [];
    const answer = route.response === file ? [] : fieldsOf(schemaOf(route.response, "output"));
    return (
      <section key={name} className="grid grid-cols-[minmax(0,1fr)] gap-4">
        <Heading depth={2} anchor={name}>
          {route.summary.replaceAll("`", "")}
        </Heading>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[13px]">
          <Badge tone={route.method === "GET" ? "info" : route.method === "DELETE" ? "bad" : "good"}>
            {route.method}
          </Badge>
          <code className="break-all">{route.path}</code>
        </div>
        <p className="text-muted">
          <Mono>{`hirz call ${area}.${name}`}</Mono> · {t("right")}: <Mono>{route.access}</Mono> · {t("forAgents")}:{" "}
          {t(`agent.${route.agent ?? "never"}`)}
        </p>
        <RequestBuilder shape={shape} />
        <Fields title={t("parameters")} fields={[...places, ...query]} />
        <Fields title={t("body")} fields={body} />
        <Fields title={t("answer")} fields={answer} />
      </section>
    );
  });
}
