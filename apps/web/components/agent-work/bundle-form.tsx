"use client";
import { type Answer, contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { MemberFields } from "@/components/agent-work/members";
import { lines, readVariables, ServiceIcon, showVariables } from "@/components/agent-work/service-form";
import { type Principal, usePrincipals } from "@/components/people/principals";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { DurationSelect } from "@/components/ui/duration";
import { Checkbox, Field, Input, Textarea, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { Advanced, MoreOptions } from "@/lib/advanced";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useSession } from "@/lib/session";

export type Bundle = Answer<typeof contract.bundles.list>["items"][number];
const hour = 3600;
const spans = [900, hour, 4 * hour, 8 * hour, 24 * hour, 7 * 24 * hour, 30 * 24 * hour];
const mono = { dir: "ltr", spellCheck: false, rows: 3, className: "font-mono text-[13px]" } as const;

/** What one kind of agent gets, and who may start it. */
export function BundleForm({ current, onClose }: { current?: Bundle; onClose: () => void }) {
  const t = useTranslations("agentWork");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const place = { project: project.slug };
  const { actor } = useSession();
  const { data: services } = useApi(contract.agentServices.list, place);
  const { data: skills } = useApi(contract.skills.list, place);
  const everybody = usePrincipals(["user", "group", "machine"]);
  const [name, setName] = useState(current?.name ?? "helper");
  const [chosen, setChosen] = useState<string[]>(current?.services.map(({ id }) => id) ?? []);
  const [taught, setTaught] = useState<string[]>(current?.skills.map(({ id }) => id) ?? []);
  const [members, setMembers] = useState<Principal[]>(current?.members ?? [{ kind: "user", id: actor.id }]);
  const [open, setOpen] = useState(current?.elsewhere === "open");
  const [hosts, setHosts] = useState((current?.hosts ?? []).join("\n"));
  const [variables, setVariables] = useState(showVariables(current?.variables ?? {}));
  const [longest, setLongest] = useState(current?.longest ?? 8 * hour);
  const create = useChange(contract.bundles.create, { onDone: onClose, quiet: true });
  const update = useChange(contract.bundles.update, {
    quiet: true,
    onDone: ({ sessions }) => {
      say(sessions ? t("appliesNow", { count: sessions }) : common("saved"));
      onClose();
    },
  });
  const error = create.error ?? update.error;
  const flip = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((one) => one !== id));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = {
      ...{ name, services: chosen, skills: taught, longest },
      members: members.map(({ kind, id }) => ({ kind, id })),
      elsewhere: open ? ("open" as const) : ("refuse" as const),
      hosts: lines(hosts),
      variables: readVariables(variables),
    };
    if (current) update.mutate({ ...place, bundle: current.id, body });
    else create.mutate({ ...place, body });
  };
  return (
    <Dialog open wide onClose={onClose} title={current?.name ?? t("newBundle")} description={t("bundleText")}>
      <form onSubmit={submit} className="grid gap-5">
        {!!error && <Notice tone="bad">{text(error)}</Notice>}
        {!!current?.running && <Notice>{t("runsNow", { count: current.running })}</Notice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={common("name")} hint={t("bundleNameHint")}>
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
          <Field label={t("longest")} hint={t("longestHint")}>
            <DurationSelect label={t("longest")} value={longest} onChange={setLongest} choices={spans} />
          </Field>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-[13px] font-medium">{t("reaches")}</legend>
          {services?.items.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {services.items.map((one) => (
                <Checkbox
                  key={one.id}
                  label={
                    <span className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:text-muted">
                      <ServiceIcon kind={one.kind} />
                      <bdi>{one.name}</bdi>
                    </span>
                  }
                  checked={chosen.includes(one.id)}
                  onCheckedChange={(on) => setChosen(flip(chosen, one.id, on))}
                />
              ))}
            </div>
          ) : (
            <p className="text-muted">{t("noServices")}</p>
          )}
        </fieldset>
        {!!skills?.items.length && (
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-[13px] font-medium">{t("skills")}</legend>
            {skills.items.map((one) => (
              <Checkbox
                key={one.id}
                label={<bdi>{one.name}</bdi>}
                checked={taught.includes(one.id)}
                onCheckedChange={(on) => setTaught(flip(taught, one.id, on))}
              />
            ))}
          </fieldset>
        )}
        <MemberFields
          label={t("members")}
          hint={t("membersHint")}
          choices={everybody}
          value={members}
          onChange={setMembers}
        />
        <Toggle label={t("elsewhere")} hint={t("elsewhereHint")} checked={open} onCheckedChange={setOpen} />
        <Advanced used={!!current?.hosts.length || !!variables}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("letThrough")} hint={t("letThroughHint")} optional={common("optional")}>
              <Textarea {...mono} value={hosts} onChange={(event) => setHosts(event.target.value)} />
            </Field>
            <Field label={t("variables")} hint={t("variablesHint")} optional={common("optional")}>
              <Textarea {...mono} value={variables} onChange={(event) => setVariables(event.target.value)} />
            </Field>
          </div>
        </Advanced>
        <div>
          <MoreOptions what={t("moreBundle")} />
        </div>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending || update.isPending}>
            {current ? common("save") : common("create")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
