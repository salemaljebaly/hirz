"use client";
import { type Answer, contract } from "@hirz/contracts";
import {
  BookOpen,
  Bot,
  CircleCheck,
  Ellipsis,
  PackageOpen,
  PencilLine,
  Play,
  Plug,
  Plus,
  ShieldQuestion,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type Bundle, BundleForm } from "@/components/agent-work/bundle-form";
import { RunAgent } from "@/components/agent-work/run";
import { type AgentService, ServiceForm, ServiceIcon } from "@/components/agent-work/service-form";
import { type Skill, SkillForm } from "@/components/agent-work/skill-form";
import { Button, IconButton } from "@/components/ui/button";
import { Confirm } from "@/components/ui/dialog";
import { useLasts } from "@/components/ui/duration";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Page } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { Tabs } from "@/components/ui/tabs";
import { complain, say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";
import { useView } from "@/lib/use-view";

const views = ["bundles", "services", "skills"] as const;
type View = (typeof views)[number];
type One = { id: string; name: string };
type Open =
  | { what: "new" }
  | { what: "run"; bundle: Bundle }
  | { what: "bundles"; item: Bundle }
  | { what: "services"; item: AgentService }
  | { what: "skills"; item: Skill }
  | { what: "remove"; item: One };

export default function ProjectAgentsPage() {
  const t = useTranslations("agentWork");
  const project = useProject();
  const manage = project.can("bundles.manage");
  const place = { project: project.slug };
  const services = useApi(contract.agentServices.list, place);
  const bundles = useApi(contract.bundles.list, place, { refetchInterval: 10_000 });
  const skills = useApi(contract.skills.list, place);
  // Without a service there is nothing to put into a bundle, so that is where it begins.
  const first: View =
    services.data && !services.data.items.length && !bundles.data?.items.length ? "services" : "bundles";
  const [view, setView] = useView<View>(first);
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const lists = { bundles, services, skills };
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ what: "new" })}>
      {t(`new.${view}`)}
    </Button>
  );
  const menu = (item: One, edit: Open, more?: React.ReactNode) =>
    manage && (
      <Actions
        item={item}
        more={more}
        onEdit={() => setOpen(edit)}
        onRemove={() => setOpen({ what: "remove", item })}
      />
    );
  return (
    <Page title={t("title")} description={t("text")} actions={!!lists[view].data?.items.length && add}>
      <Tabs
        label={t("title")}
        value={view}
        onChange={setView}
        tabs={views.map((value) => ({ value, title: t(value) }))}
      />
      {view === "bundles" && (
        <Records
          result={bundles}
          icon={<PackageOpen />}
          empty={t("empty.bundles")}
          emptyText={t("emptyText.bundles")}
          action={add}
        >
          {(bundle) => (
            <BundleCard
              key={bundle.id}
              bundle={bundle}
              onRun={() => setOpen({ what: "run", bundle })}
              menu={menu(bundle, { what: "bundles", item: bundle })}
            />
          )}
        </Records>
      )}
      {view === "services" && (
        <Records
          result={services}
          icon={<Plug />}
          empty={t("empty.services")}
          emptyText={t("emptyText.services")}
          action={add}
        >
          {(service) => (
            <ServiceCard
              key={service.id}
              service={service}
              menu={menu(service, { what: "services", item: service }, <CheckItem service={service} />)}
            />
          )}
        </Records>
      )}
      {view === "skills" && (
        <Records
          result={skills}
          icon={<BookOpen />}
          empty={t("empty.skills")}
          emptyText={t("emptyText.skills")}
          action={add}
        >
          {(skill) => (
            <RecordCard
              key={skill.id}
              title={<bdi>{skill.name}</bdi>}
              text={skill.description}
              actions={menu(skill, { what: "skills", item: skill })}
            />
          )}
        </Records>
      )}
      {open?.what === "new" &&
        {
          bundles: <BundleForm onClose={close} />,
          services: <ServiceForm onClose={close} />,
          skills: <SkillForm onClose={close} />,
        }[view]}
      {open?.what === "bundles" && <BundleForm current={open.item} onClose={close} />}
      {open?.what === "services" && <ServiceForm current={open.item} onClose={close} />}
      {open?.what === "skills" && <SkillForm current={open.item} onClose={close} />}
      {open?.what === "run" && <RunAgent bundle={open.bundle} project={project.slug} onClose={close} />}
      {open?.what === "remove" && <Remove view={view} item={open.item} onClose={close} />}
    </Page>
  );
}

function Actions({
  item,
  more,
  onEdit,
  onRemove,
}: {
  item: One;
  more?: React.ReactNode;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const common = useTranslations("common");
  return (
    <Menu
      trigger={<IconButton label={common("moreFor", { name: item.name })} icon={<Ellipsis className="size-4" />} />}
    >
      <MenuItem icon={<PencilLine />} onSelect={onEdit}>
        {common("edit")}
      </MenuItem>
      {more}
      <MenuSeparator />
      <MenuItem danger icon={<Trash2 />} onSelect={onRemove}>
        {common("remove")}
      </MenuItem>
    </Menu>
  );
}

function BundleCard({ bundle, onRun, menu }: { bundle: Bundle; onRun: () => void; menu: React.ReactNode }) {
  const t = useTranslations("agentWork");
  const lasts = useLasts();
  const { data } = useApi(contract.bundles.mine);
  const mine = data?.items.some(({ id }) => id === bundle.id);
  const who = bundle.members.map(({ name }) => name);
  return (
    <RecordCard
      title={<bdi>{bundle.name}</bdi>}
      badges={
        <>
          {bundle.running > 0 && <Badge tone="good">{t("running", { count: bundle.running })}</Badge>}
          {bundle.elsewhere === "open" && <Badge tone="warn">{t("open")}</Badge>}
        </>
      }
      text={[
        t("for", { names: `${who.slice(0, 3).join(", ")}${who.length > 3 ? ` +${who.length - 3}` : ""}` }),
        t("upTo", { time: lasts(bundle.longest) }),
      ]
        .map(apart)
        .join(" · ")}
      actions={
        <>
          {mine && (
            <Button size="sm" icon={<Play className="size-3.5" />} onClick={onRun}>
              {t("run")}
            </Button>
          )}
          {menu}
        </>
      }
    >
      {bundle.services.length + bundle.skills.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {bundle.services.map((one) => (
            <li key={one.id}>
              <Badge className="[&_svg]:size-3.5">
                <ServiceIcon kind={one.kind} />
                <bdi>{one.name}</bdi>
              </Badge>
            </li>
          ))}
          {bundle.skills.map((one) => (
            <li key={one.id}>
              <Badge tone="info">
                <BookOpen className="size-3.5" aria-hidden />
                <bdi>{one.name}</bdi>
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </RecordCard>
  );
}

const placeOf = ({ kind, settings }: AgentService) =>
  kind === "http"
    ? (settings.hosts as string[]).join(", ")
    : kind === "mcp"
      ? String(settings.url)
      : `${settings.host}:${settings.port}`;

function ServiceCard({ service, menu }: { service: AgentService; menu: React.ReactNode }) {
  const t = useTranslations("agentWork");
  const { ask, bundles } = service;
  const methods = (service.settings.methods ?? []) as string[];
  return (
    <RecordCard
      title={
        <>
          <span className="grid size-8 place-items-center rounded-lg bg-sunken text-muted [&_svg]:size-4">
            <ServiceIcon kind={service.kind} />
          </span>
          <bdi>{service.name}</bdi>
        </>
      }
      badges={
        <>
          {methods.length > 0 && !methods.includes("POST") && <Badge>{t("mays.read")}</Badge>}
          {ask && (
            <Badge tone="info">
              <ShieldQuestion className="size-3.5" aria-hidden />
              {t("asksFirst")}
            </Badge>
          )}
        </>
      }
      text={
        <>
          <bdi className="font-mono break-all">{placeOf(service)}</bdi>
          {" · "}
          {bundles.length ? (
            <>
              <Bot className="inline size-3.5" aria-hidden /> <bdi>{bundles.map(({ name }) => name).join(", ")}</bdi>
            </>
          ) : (
            t("inNoBundle")
          )}
        </>
      }
      actions={menu}
    />
  );
}

/** Whether every credential is still there. */
function CheckItem({ service }: { service: AgentService }) {
  const t = useTranslations("agentWork");
  const project = useProject();
  const check = useChange(contract.agentServices.check, {
    onDone: ({ problems }: Answer<typeof contract.agentServices.check>) =>
      problems.length ? complain(problems.join(" ")) : say(t("allThere", { name: service.name })),
  });
  return (
    <MenuItem icon={<CircleCheck />} onSelect={() => check.mutate({ project: project.slug, service: service.id })}>
      {t("check")}
    </MenuItem>
  );
}

function Remove({ view, item, onClose }: { view: View; item: One; onClose: () => void }) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const { slug: project } = useProject();
  const done = { onDone: onClose };
  const [bundle, service, skill] = [
    useChange(contract.bundles.delete, done),
    useChange(contract.agentServices.delete, done),
    useChange(contract.skills.delete, done),
  ];
  const remove = {
    bundles: () => bundle.mutate({ project, bundle: item.id }),
    services: () => service.mutate({ project, service: item.id }),
    skills: () => skill.mutate({ project, skill: item.id }),
  }[view];
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: item.name })}
      description={t(`removeText.${view}`)}
      action={common("remove")}
      busy={bundle.isPending || service.isPending || skill.isPending}
      onConfirm={remove}
    />
  );
}
