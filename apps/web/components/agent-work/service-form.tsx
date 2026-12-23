"use client";
import {
  type AgentServiceKind,
  type Answer,
  agentServiceKinds,
  agentServiceTemplates,
  type BodyInput,
  contract,
  type Source,
} from "@hirz/contracts";
import { Database, Globe, SquareTerminal, Waypoints } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { MemberFields } from "@/components/agent-work/members";
import { SourceField } from "@/components/agent-work/source";
import { type Principal, usePrincipals } from "@/components/people/principals";
import { Button } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Gallery, type Tile } from "@/components/ui/gallery";
import { Notice } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

export type AgentService = Answer<typeof contract.agentServices.list>["items"][number];
type Ask = NonNullable<AgentService["ask"]>;
type Body = BodyInput<typeof contract.agentServices.create>;
type TemplateName = keyof typeof agentServiceTemplates;
type Pick = AgentServiceKind | TemplateName;

const reading = ["GET", "HEAD", "OPTIONS"];
const writing = ["POST", "PUT", "PATCH", "DELETE"];
const same = (a: string[], b: string[]) => a.length === b.length && a.every((one) => b.includes(one));
export const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
export const readVariables = (text: string) =>
  Object.fromEntries(
    lines(text).map((line) => {
      const at = line.indexOf("=");
      return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
export const showVariables = (variables: Record<string, string>) =>
  Object.entries(variables)
    .map(([name, value]) => `${name}=${value}`)
    .join("\n");

const icons: Record<AgentServiceKind, ReactNode> = {
  http: <Globe />,
  mcp: <Waypoints />,
  postgresql: <Database />,
  mysql: <Database />,
  redis: <Database />,
  ssh: <SquareTerminal />,
};
export const ServiceIcon = ({ kind }: { kind: AgentServiceKind }) => icons[kind];

type Draft = {
  hosts: string;
  url: string;
  type: "bearer" | "basic" | "aws" | "none";
  header: string;
  prefix: string;
  host: string;
  port: string;
  database: string;
  tls: "on" | "off";
  hostKey: string;
  username: string;
  value?: Source | undefined;
  password?: Source | undefined;
  privateKey?: Source | undefined;
  keyId?: Source | undefined;
  secretKey?: Source | undefined;
  ca: string;
  may: "all" | "read" | "own";
  methods: string[];
  paths: string;
  tools: string;
  ask: "no" | "writes" | "all" | "own";
  askTools: string;
  hook: string;
  variables: string;
};
type Known = {
  hosts?: string[];
  url?: string;
  credential?: Partial<Omit<Draft, "type">> & { type: Draft["type"]; username?: string | Source };
  host?: string;
  port?: number;
  database?: string;
  tls?: "on" | "off";
  hostKey?: string;
  username?: string | Source;
  password?: Source;
  privateKey?: Source;
  ca?: string;
  methods?: string[];
  paths?: string[];
  tools?: string[];
};
const ports: Partial<Record<AgentServiceKind, string>> = {
  postgresql: "5432",
  mysql: "3306",
  redis: "6379",
  ssh: "22",
};

function draftOf(kind: AgentServiceKind, current?: AgentService, template?: TemplateName): Draft {
  const known = (current?.settings ?? {}) as Known;
  const facts = template && {
    ...{ header: "Authorization", prefix: "Bearer", user: undefined },
    ...agentServiceTemplates[template],
  };
  const credential = known.credential;
  const methods = known.methods ?? [];
  const ask = current?.ask;
  const askAll = ask && !ask.methods.length && !ask.paths.length && !ask.tools.length;
  const username = credential?.username ?? known.username ?? facts?.user ?? "";
  return {
    hosts: (known.hosts ?? facts?.hosts ?? []).join("\n"),
    url: known.url ?? "",
    type: credential?.type ?? (current ? "none" : facts?.user ? "basic" : "bearer"),
    header: credential?.header ?? facts?.header ?? "Authorization",
    prefix: credential?.prefix ?? (facts && facts.header !== "Authorization" ? "" : (facts?.prefix ?? "Bearer")),
    host: known.host ?? "",
    port: String(known.port ?? ports[kind] ?? ""),
    database: known.database ?? "",
    tls: known.tls ?? "on",
    hostKey: known.hostKey ?? "",
    username: typeof username === "string" ? username : "",
    value: credential?.value,
    password: credential?.password ?? known.password,
    privateKey: known.privateKey,
    keyId: credential?.keyId,
    secretKey: credential?.secretKey,
    ca: known.ca ?? "",
    may: !methods.length ? "all" : same(methods, reading) ? "read" : "own",
    methods,
    paths: (known.paths ?? []).join("\n"),
    tools: (known.tools ?? []).join("\n"),
    ask: !ask ? "no" : askAll ? "all" : same(ask.methods, writing) && !ask.paths.length ? "writes" : "own",
    askTools: (ask?.tools ?? []).join("\n"),
    hook: current?.hook?.url ?? "",
    variables: showVariables(
      current?.variables ?? Object.fromEntries((facts?.variables ?? []).map((name) => [name, "filled-in-by-hirz"])),
    ),
  };
}

function settingsOf(kind: AgentServiceKind, draft: Draft, before: Record<string, unknown> = {}) {
  const { value, password, privateKey, keyId, secretKey } = draft;
  const kept = (before.credential ?? {}) as Known["credential"];
  // A name that is itself a secret can be set with the API. It stays what it was.
  const user = (old: unknown) => draft.username || (typeof old === "object" && old ? old : "");
  const credential = {
    none: { type: "none" },
    bearer: { type: "bearer", header: draft.header, prefix: draft.prefix, value },
    basic: { type: "basic", username: user(kept?.username), password },
    aws: { ...(kept?.type === "aws" && kept), type: "aws", keyId, secretKey },
  }[draft.type];
  const ca = draft.ca.trim() ? { ca: draft.ca.trim() } : {};
  const { ca: _, ...rest } = before;
  if (kind === "http") {
    const methods = { all: [], read: reading, own: draft.methods }[draft.may];
    return { ...rest, hosts: lines(draft.hosts), credential, methods, paths: lines(draft.paths), ...ca };
  }
  if (kind === "mcp") return { ...rest, url: draft.url, credential, tools: lines(draft.tools), ...ca };
  const login = { username: user(before.username), ...(password && { password }) };
  const place = { host: draft.host, port: Number(draft.port) };
  if (kind === "ssh") return { ...place, ...login, hostKey: draft.hostKey, ...(privateKey && { privateKey }) };
  return { ...place, ...login, tls: draft.tls, ...ca, ...(kind !== "redis" && { database: draft.database }) };
}
function askOf(draft: Draft, before: Ask | null | undefined, approvers: Principal[]): Body["ask"] {
  if (draft.ask === "no") return null;
  const who = approvers as Ask["approvers"];
  const none = { methods: [], paths: [], tools: [] };
  if (draft.ask === "all") return { ...none, approvers: who };
  if (draft.ask === "writes") return { ...none, methods: writing as Ask["methods"], approvers: who };
  return { ...(before ?? none), tools: lines(draft.askTools), approvers: who };
}

const kinds = Object.keys(agentServiceKinds) as AgentServiceKind[];
const templates = Object.keys(agentServiceTemplates) as TemplateName[];
const isTemplate = (pick: Pick): pick is TemplateName => pick in agentServiceTemplates;

export function ServiceForm({ current, onClose }: { current?: AgentService; onClose: () => void }) {
  const t = useTranslations("agentWork");
  const [picked, setPicked] = useState<Pick | undefined>(current?.kind);
  const [hookKey, setHookKey] = useState<string>();
  const tiles: Tile<Pick>[] = [
    ...kinds.map((key) => ({
      key,
      title: key === "http" ? t("anyApi") : agentServiceKinds[key].title,
      icon: icons[key],
      hint: t(`kindHints.${key}`),
    })),
    ...templates.map((key) => ({
      key,
      title: agentServiceTemplates[key].title,
      hint: <bdi>{agentServiceTemplates[key].hosts[0]}</bdi>,
    })),
  ];
  const title = picked && (isTemplate(picked) ? agentServiceTemplates[picked].title : agentServiceKinds[picked].title);
  if (hookKey)
    return (
      <Dialog open onClose={onClose} title={t("hookKey")} description={t("hookKeyText")}>
        <CopyBlock value={hookKey} />
        <div className="mt-6 flex justify-end">
          <Button look="primary" onClick={onClose}>
            {t("copied")}
          </Button>
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={current?.name ?? title ?? t("newService")}
      description={t(picked ? "serviceText" : "serviceChoose")}
    >
      {picked ? (
        <Details
          kind={isTemplate(picked) ? "http" : picked}
          {...(isTemplate(picked) && { template: picked })}
          {...(current && { current })}
          onClose={onClose}
          onDone={({ hookKey }) => (hookKey ? setHookKey(hookKey) : onClose())}
        />
      ) : (
        <Gallery label={t("findService")} tiles={tiles} onPick={setPicked} />
      )}
    </Dialog>
  );
}

function Details({
  kind,
  template,
  current,
  onClose,
  onDone,
}: {
  kind: AgentServiceKind;
  template?: TemplateName;
  current?: AgentService;
  onClose: () => void;
  onDone: (made: { hookKey: string | null }) => void;
}) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const people = usePrincipals(["user", "group"]);
  const [name, setName] = useState(current?.name ?? template ?? (kind === "http" ? "" : kind));
  const [draft, setDraft] = useState(() => draftOf(kind, current, template));
  const [approvers, setApprovers] = useState<Principal[]>(current?.ask?.approvers ?? []);
  const set = (next: Partial<Draft>) => setDraft((now) => ({ ...now, ...next }));
  const create = useChange(contract.agentServices.create, { onDone, quiet: true });
  const update = useChange(contract.agentServices.update, { onDone, quiet: true });
  const error = create.error ?? update.error;
  const web = kind === "http" || kind === "mcp";
  const typed = (key: keyof Draft, label: string, more: { hint?: string; required?: boolean; many?: boolean } = {}) => {
    const { hint, required = false, many } = more;
    const value = String(draft[key] ?? "");
    const shared = { value, required, dir: "ltr" as const, spellCheck: false };
    return (
      <Field label={label} hint={hint} {...(!required && { optional: common("optional") })}>
        {many ? (
          <Textarea
            {...shared}
            rows={2}
            className="font-mono text-[13px]"
            onChange={(event) => set({ [key]: event.target.value })}
          />
        ) : (
          <Input {...shared} onValueChange={(next) => set({ [key]: String(next) })} />
        )}
      </Field>
    );
  };
  const source = (key: "value" | "password" | "privateKey" | "keyId" | "secretKey", label: string, required = true) => (
    <SourceField label={label} value={draft[key]} onChange={(value) => set({ [key]: value })} required={required} />
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = {
      name,
      settings: settingsOf(kind, draft, current?.settings) as Record<string, unknown>,
      variables: readVariables(draft.variables),
      ask: askOf(draft, current?.ask, approvers),
      hook: draft.hook ? { ...(current?.hook ?? { methods: [], paths: [], tools: [] }), url: draft.hook } : null,
    };
    if (current) update.mutate({ project: project.slug, service: current.id, body });
    else create.mutate({ project: project.slug, body: { kind, ...body } });
  };
  const credentials =
    kind === "http" ? (["bearer", "basic", "aws", "none"] as const) : (["bearer", "basic", "none"] as const);
  const asks =
    kind === "http"
      ? (["no", "writes", "all"] as const)
      : kind === "mcp"
        ? (["no", "own", "all"] as const)
        : (["no", "all"] as const);
  return (
    <form onSubmit={submit} className="grid gap-4">
      {!!error && <Notice tone="bad">{text(error)}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={common("name")} hint={t("serviceNameHint")}>
          <Input
            value={name}
            onValueChange={(next) => setName(String(next))}
            required
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            maxLength={60}
            dir="ltr"
            spellCheck={false}
          />
        </Field>
        {kind === "mcp" && typed("url", t("mcpUrl"), { required: true })}
        {!web && typed("host", t("host"), { required: true })}
        {!web && typed("port", t("port"), { required: true })}
        {(kind === "postgresql" || kind === "mysql") &&
          typed("database", t("database"), { required: kind === "postgresql" })}
        {!web && typed("username", t("username"), { required: kind !== "redis" })}
      </div>
      {kind === "http" && typed("hosts", t("hosts"), { hint: t("hostsHint"), required: true, many: true })}
      {web && !template && (
        <Field label={t("credential")}>
          <Select
            label={t("credential")}
            value={draft.type}
            onChange={(type) => set({ type })}
            options={credentials.map((value) => ({ value, label: t(`credentials.${value}`) }))}
          />
        </Field>
      )}
      {web && draft.type === "bearer" && source("value", t("token"))}
      {web && draft.type === "basic" && (
        <>
          {!template && typed("username", t("username"), { required: true })}
          {source("password", t("password"))}
        </>
      )}
      {web && draft.type === "aws" && (
        <>
          {source("keyId", t("keyId"))}
          {source("secretKey", t("secretKey"))}
        </>
      )}
      {kind === "ssh" && (
        <>
          {source("privateKey", t("privateKey"), !draft.password)}
          <Advanced used={!!draft.password}>{source("password", t("password"), false)}</Advanced>
          {typed("hostKey", t("hostKey"), { hint: t("hostKeyHint"), required: true })}
        </>
      )}
      {!web && kind !== "ssh" && source("password", t("password"), kind !== "redis")}
      <div className="grid gap-4 sm:grid-cols-2">
        {kind === "http" && (
          <Field label={t("may")}>
            <Select
              label={t("may")}
              value={draft.may}
              onChange={(may) => set({ may })}
              options={(draft.methods.length && draft.may === "own" ? ["all", "read", "own"] : ["all", "read"]).map(
                (value) => ({
                  value: value as Draft["may"],
                  label: value === "own" ? draft.methods.join(", ") : t(`mays.${value as "all" | "read"}`),
                }),
              )}
            />
          </Field>
        )}
        <Field label={t("ask")} hint={draft.ask !== "no" && t("askHint")}>
          <Select
            label={t("ask")}
            value={draft.ask}
            onChange={(ask) => set({ ask })}
            options={(asks.includes(draft.ask as never) ? asks : [...asks, "own" as const]).map((value) => ({
              value,
              label: t(`asks.${!web && value === "all" ? "connect" : value}`),
            }))}
          />
        </Field>
        {kind === "mcp" && typed("tools", t("tools"), { hint: t("toolsHint"), many: true })}
        {kind === "mcp" && draft.ask === "own" && typed("askTools", t("askTools"), { required: true, many: true })}
      </div>
      {draft.ask !== "no" && (
        <MemberFields
          label={t("approvers")}
          hint={t("approversHint")}
          choices={people}
          value={approvers}
          onChange={setApprovers}
        />
      )}
      <Advanced used={!!draft.paths || !!draft.hook || !!draft.ca || draft.tls === "off"}>
        <div className="grid gap-4 sm:grid-cols-2">
          {web && draft.type === "bearer" && typed("header", t("header"), { required: true })}
          {web && draft.type === "bearer" && typed("prefix", t("prefix"), { hint: t("prefixHint") })}
          {kind === "http" && typed("paths", t("paths"), { hint: t("pathsHint"), many: true })}
          {!web && kind !== "ssh" && (
            <Field label={t("tls")}>
              <Select
                label={t("tls")}
                value={draft.tls}
                onChange={(tls) => set({ tls })}
                options={(["on", "off"] as const).map((value) => ({ value, label: t(`tlsChoices.${value}`) }))}
              />
            </Field>
          )}
          {kind !== "ssh" && typed("ca", t("ca"), { hint: t("caHint"), many: true })}
          {typed("variables", t("variables"), { hint: t("variablesHint"), many: true })}
        </div>
        {typed("hook", t("hook"), { hint: t("hookHint") })}
      </Advanced>
      <div>
        <MoreOptions what={t("moreService")} />
      </div>
      <DialogActions onCancel={onClose}>
        <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
          {current ? common("save") : common("add")}
        </Button>
      </DialogActions>
    </form>
  );
}
