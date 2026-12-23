"use client";
import { type ApplePlan, appleKinds, contract, type MobileApp } from "@hirz/contracts";
import { CircleCheck, Download, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Code, Notice, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { say } from "@/components/ui/toast";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Kind = (typeof appleKinds)[number];
type Device = { name: string; udid: string };
const kindOf = (app: MobileApp | undefined): Kind =>
  appleKinds.find((kind) => app?.ios?.profiles.some(({ profile }) => profile?.kind === kind)) ?? "app-store";

type Step = ApplePlan["steps"][number];
const stepOf = (how: Step["do"], what: Step["what"]) =>
  what === "device" ? what : (`${how === "bring" ? how : "make"}-${what}` as const);

/** Exactly what would happen at Apple. The button carries out this plan, or nothing. */
export function FromApple({
  app,
  environment,
  path,
  onClose,
}: {
  app: MobileApp | undefined;
  environment: string;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations("mobile.apple");
  const words = useTranslations("mobile");
  const common = useTranslations("common");
  const text = useErrorText();
  const { day } = useDates();
  const project = useProject();
  const [kind, setKind] = useState(() => kindOf(app));
  const [apps, setApps] = useState<string[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [problem, setProblem] = useState<string>();
  const place = { project: project.slug };
  const body = { environment, path, kind, apps, devices };
  const plan = useApi(contract.mobile.applePlan, { ...place, body }, { keep: true });
  const change = useChange(contract.mobile.apple, {
    quiet: true,
    onDone: ({ request, problem }) => {
      if (problem) return setProblem(problem);
      say(words(request ? "waits" : "add.done"));
      onClose();
    },
  });
  const { data, isFetching } = plan;
  // A plan for other apps than the ones that are chosen now is not the one that somebody agrees to.
  const looking = plan.isPending || plan.isPlaceholderData || (isFetching && !change.isPending);
  const listed = new Set(
    [...apps, ...(data?.fine ?? []), ...(data?.steps ?? [])].map((one) => (typeof one === "string" ? one : one.name)),
  );
  /** Chosen in this window, so it can be taken out again. */
  const isMine = (what: Step["what"], name: string) =>
    what === "device" ? devices.some((one) => one.name === name) : what === "profile" && apps.includes(name);
  const free = data?.account.apps.filter(({ app }) => !listed.has(app)) ?? [];
  const error = plan.error ?? change.error;
  return (
    <Drawer open wide onClose={onClose} title={t("title")} description={t("text")}>
      <div className="grid gap-5">
        {!!(problem || error) && (
          <Notice
            tone="bad"
            action={
              <Button
                size="sm"
                onClick={() => {
                  setProblem(undefined);
                  change.reset();
                  void plan.refetch();
                }}
              >
                {common("tryAgain")}
              </Button>
            }
          >
            {problem ? t("half", { problem }) : (fieldProblem(error, "devices") ?? text(error))}
          </Notice>
        )}
        <div className="fields">
          <Field label={t("kind")}>
            <Select
              label={t("kind")}
              value={kind}
              onChange={setKind}
              options={appleKinds.map((value) => ({ value, label: words(`profileKinds.${value}`) }))}
            />
          </Field>
          <Field label={t("app")}>
            <Select
              label={t("app")}
              value={null}
              onChange={(next: string) => setApps([...apps, next])}
              placeholder={t("chooseApp")}
              disabled={!free.length}
              options={free.map(({ app, name }) => ({
                value: app,
                label: <bdi dir="ltr">{app}</bdi>,
                ...(name !== app && { hint: <bdi>{name}</bdi> }),
              }))}
            />
          </Field>
        </div>
        {kind !== "app-store" && data && (
          <AddDevice onAdd={(one) => setDevices([...devices, one])} count={data.account.devices.length} />
        )}
        {looking && !plan.error ? (
          <div role="status" className="grid gap-2">
            <p className="text-muted">{t("reading")}</p>
            <Skeleton className="h-32 rounded-lg" />
          </div>
        ) : (
          data && (
            <>
              {data.problems.map(({ code, name }) => (
                <Notice key={code + name} tone={code === "no-app" ? "neutral" : "warn"}>
                  {t.rich(`problems.${code}`, { name: () => <Code>{name}</Code> })}
                </Notice>
              ))}
              {data.steps.length + data.fine.length > 0 && (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {data.steps.map(({ do: how, what, name, why }) => (
                    <li key={what + name} className="flex items-start gap-3 px-3 py-2.5">
                      {how === "bring" ? (
                        <Download className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                      ) : (
                        <Plus className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                      )}
                      <div className="grid min-w-0 gap-0.5">
                        <p>{t(`steps.${stepOf(how, what)}`)}</p>
                        <p className="text-[13px] text-muted">
                          {what === "certificate" ? null : (
                            <>
                              <Code className="break-all">{name}</Code>
                              {what === "profile" && " · "}
                            </>
                          )}
                          {what !== "device" && t(`whys.${why}`)}
                        </p>
                      </div>
                      {isMine(what, name) && (
                        <IconButton
                          label={common("removeOne", { name })}
                          icon={<X className="size-4" />}
                          className="ms-auto"
                          onClick={() =>
                            what === "device"
                              ? setDevices(devices.filter((one) => one.name !== name))
                              : setApps(apps.filter((one) => one !== name))
                          }
                        />
                      )}
                    </li>
                  ))}
                  {data.fine.map(({ what, name, until }) => (
                    <li key={what + name} className="flex items-start gap-3 px-3 py-2.5">
                      <CircleCheck className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />
                      <div className="grid min-w-0 gap-0.5">
                        <p>{words(what === "certificate" ? "certificate" : "add.kinds.profile")}</p>
                        <p className="text-[13px] text-muted">
                          <bdi className="break-all">{name}</bdi> · {words("add.goodUntil", { day: day(until) })}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {data.hints.map(({ code, names }) => (
                <Notice key={code} tone={code === "bring-certificate" ? "warn" : "neutral"}>
                  {t.rich(`hints.${code}`, {
                    count: names.length,
                    names: () => <Code className="break-all">{names.join(", ")}</Code>,
                  })}
                </Notice>
              ))}
              {!data.steps.length && !data.problems.length && <p className="text-muted">{t("nothing")}</p>}
              {data.steps.some(({ what, do: how }) => what === "certificate" && how === "make") && (
                <p className="text-[13px] text-muted">
                  {t("certificates", { count: data.account.certificates.length })}
                </p>
              )}
            </>
          )
        )}
        <DialogActions onCancel={onClose}>
          {project.can("secrets.write") && (
            <Button
              look="primary"
              busy={change.isPending}
              disabled={looking || !data?.steps.length}
              onClick={() => {
                setProblem(undefined);
                change.mutate({ ...place, body: { ...body, plan: data!.id } });
              }}
            >
              {t(!data?.steps.length || data.steps.some((step) => step.do !== "bring") ? "action" : "bring")}
            </Button>
          )}
        </DialogActions>
      </div>
    </Drawer>
  );
}

function AddDevice({ onAdd, count }: { onAdd: (device: Device) => void; count: number }) {
  const t = useTranslations("mobile.apple");
  const name = useRef<HTMLInputElement>(null);
  const udid = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string>();
  const add = () => {
    const one = { name: name.current!.value.trim(), udid: udid.current!.value.trim() };
    if (!one.name || !/^[0-9A-Fa-f-]{24,40}$/.test(one.udid)) return setProblem(t("deviceWrong"));
    setProblem(undefined);
    onAdd(one);
    name.current!.value = "";
    udid.current!.value = "";
  };
  return (
    <section className="grid gap-3">
      <div className="grid gap-0.5">
        <h3 className="font-medium">{t("devices", { count })}</h3>
        <p className="text-[13px] text-muted">{t("devicesText")}</p>
      </div>
      <div className="fields">
        <Field label={t("deviceName")}>
          <Input ref={name} maxLength={50} />
        </Field>
        <Field label="UDID" error={problem}>
          <Input ref={udid} dir="ltr" spellCheck={false} className="font-mono" />
        </Field>
      </div>
      <Button className="justify-self-start" icon={<Plus className="size-4" />} onClick={add}>
        {t("deviceAdd")}
      </Button>
    </section>
  );
}
