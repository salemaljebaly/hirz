"use client";
import { type Answer, contract } from "@hirz/contracts";
import { ArrowLeft, Check, Clock, Eye, EyeOff, Siren, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Status } from "@/components/requests/status";
import { Button } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/field";
import { FileName } from "@/components/ui/file";
import { Badge, Card, Code, Empty, Notice, Page, Setting, Skeleton } from "@/components/ui/parts";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";
import { apart } from "@/lib/text";
import { useActionName } from "@/lib/words";

type Details = Answer<typeof contract.requests.get>;

export default function RequestPage() {
  const params = useParams<{ project: string; request: string }>();
  const text = useErrorText();
  const [reveal, setReveal] = useState(false);
  const { data, error } = useApi(contract.requests.get, { ...params, query: { reveal } }, { keep: true });
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64" />;
  return <View request={data} place={params} reveal={reveal} onReveal={setReveal} />;
}

function View({
  request,
  place,
  reveal,
  onReveal,
}: {
  request: Details;
  place: { project: string; request: string };
  reveal: boolean;
  onReveal: (reveal: boolean) => void;
}) {
  const t = useTranslations("requests");
  const common = useTranslations("common");
  const certificates = useTranslations("certificates");
  const actionName = useActionName();
  const { actor } = useSession();
  const { ago, full } = useDates();
  const [asking, setAsking] = useState<"approve" | "refuse" | "glass">();
  const close = () => setAsking(undefined);
  const review = useChange(contract.requests.review, {
    onDone: () => {
      say(common("saved"));
      close();
    },
  });
  const glass = useChange(contract.requests.breakGlass, { onDone: close });
  const cancel = useChange(contract.requests.cancel);
  const open = request.status === "open";
  const mine = request.requester.id === actor.id;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const words = String(new FormData(event.currentTarget).get("words") ?? "");
    if (asking === "glass") glass.mutate({ ...place, body: { reason: words } });
    else if (asking) review.mutate({ ...place, body: { decision: asking, comment: words } });
  };
  return (
    <Page
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Link href="/requests" aria-label={common("back")} className="text-muted hover:text-ink">
            <ArrowLeft className="flip size-5" aria-hidden />
          </Link>
          {request.reason || t(`kinds.${request.kind}`)}
          <Status request={request} />
        </span>
      }
      description={
        <>
          {mine ? t("byMe") : t("by", { name: request.requester.name })} · {request.project.name} ·{" "}
          {request.environment && (
            <>
              <span dir="ltr">{request.environment}</span> ·{" "}
            </>
          )}
          <time dateTime={request.createdAt} title={full(request.createdAt)}>
            {ago(request.createdAt)}
          </time>
          {open && ` · ${t("ends", { when: ago(request.expiresAt) })}`}
        </>
      }
      actions={
        open && (
          <>
            {mine && (
              <Button busy={cancel.isPending} onClick={() => cancel.mutate(place)}>
                {t("takeBack")}
              </Button>
            )}
            {request.mayBreakGlass && (
              <Button look="danger" icon={<Siren className="size-4" />} onClick={() => setAsking("glass")}>
                {t("glass")}
              </Button>
            )}
            {request.mayReview && (
              <>
                <Button icon={<X className="size-4" />} onClick={() => setAsking("refuse")}>
                  {t("refuse")}
                </Button>
                <Button look="primary" icon={<Check className="size-4" />} onClick={() => setAsking("approve")}>
                  {t("approve")}
                </Button>
              </>
            )}
          </>
        )
      }
    >
      {request.status === "outdated" && <Notice tone="warn">{t("outdatedText")}</Notice>}
      {request.access && (
        <Setting title={t("wants")}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
            <dt className="text-muted">{t("rights")}</dt>
            <dd>{request.access.actions.map((action) => apart(actionName(action))).join(" · ")}</dd>
            <dt className="text-muted">{t("folder")}</dt>
            <dd>
              <Code>{request.access.path}</Code>
            </dd>
            {request.access.hours && (
              <>
                <dt className="text-muted">{t("howLong")}</dt>
                <dd>{t("hours", { count: request.access.hours })}</dd>
              </>
            )}
            {request.ticket && (
              <>
                <dt className="text-muted">{t("ticket")}</dt>
                <dd>
                  <Code>{request.ticket}</Code> {request.auto && <Badge>{t(`auto.${request.auto}`)}</Badge>}
                </dd>
              </>
            )}
          </dl>
        </Setting>
      )}
      {request.certificate && (
        <Setting title={t("wantsCertificate")}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
            <dt className="text-muted">{certificates("names")}</dt>
            <dd className="flex flex-wrap gap-x-3 gap-y-1">
              {(request.certificate.names.length
                ? request.certificate.names
                : [request.certificate.commonName ?? ""]
              ).map((name) => (
                <Code key={name} className="break-all">
                  {name}
                </Code>
              ))}
            </dd>
            <dt className="text-muted">{certificates("rule")}</dt>
            <dd>
              <Code>{request.certificate.profile}</Code>
            </dd>
            <dt className="text-muted">{t("howLong")}</dt>
            <dd>{certificates("forDays", { days: request.certificate.days })}</dd>
          </dl>
        </Setting>
      )}
      {request.signing && (
        <Setting title={t("wantsSigning")}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
            <dt className="text-muted">{t("key")}</dt>
            <dd>
              <Code>{request.signing.key}</Code>
            </dd>
            <dt className="text-muted">{t("signatures")}</dt>
            <dd>{request.signing.signatures}</dd>
            <dt className="text-muted">{t("howLong")}</dt>
            <dd>{t("hours", { count: request.signing.hours })}</dd>
          </dl>
        </Setting>
      )}
      {request.kind === "change" && (
        <section className="grid gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">{t("changes", { count: request.changes.length })}</h2>
            {request.changes.some((c) => c.kind !== "delete") && (
              <Button
                size="sm"
                look="ghost"
                icon={reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                onClick={() => onReveal(!reveal)}
              >
                {t(reveal ? "hide" : "show")}
              </Button>
            )}
          </div>
          <ul className="grid gap-2">
            {request.changes.map((change) => (
              <li key={`${change.path}/${change.name}`}>
                <Card className="grid gap-2 p-3">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={change.kind === "create" ? "good" : change.kind === "delete" ? "bad" : "warn"}>
                      {t(`changeKinds.${change.kind}`)}
                    </Badge>
                    <Code>
                      {change.path === "/" ? "" : `${change.path}/`}
                      {change.name}
                      {change.newName && change.newName !== change.name && ` → ${change.newName}`}
                    </Code>
                    {change.changedMeanwhile && open && <Badge tone="warn">{t("meanwhile")}</Badge>}
                  </span>
                  {reveal && (change.before !== null || change.after !== null) && (
                    <span dir="ltr" className="grid gap-1 font-mono text-[13px] break-all whitespace-pre-wrap">
                      {change.before !== null && (
                        <span className="rounded bg-bad-soft px-2 py-1 text-bad">
                          - {change.files.before ? <FileName file={change.files.before} /> : change.before}
                        </span>
                      )}
                      {change.after !== null && (
                        <span className="rounded bg-good-soft px-2 py-1 text-good">
                          + {change.files.after ? <FileName file={change.files.after} /> : change.after}
                        </span>
                      )}
                    </span>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Setting title={t("steps")}>
        <ol className="grid gap-3">
          {request.approvals.map((step) => {
            const reviews = request.reviews.filter((r) => r.step === step.step);
            const passed = step.step < request.step || ["merged", "approved", "outdated"].includes(request.status);
            return (
              <li key={step.step} className="grid gap-1.5 rounded-lg border border-line p-3">
                <span className="flex items-center gap-2 font-medium">
                  {passed ? (
                    <Check className="size-4 text-good" aria-hidden />
                  ) : (
                    <Clock className="size-4 text-muted" aria-hidden />
                  )}
                  {t("step", { number: step.step + 1, needed: step.needed })}
                </span>
                <span className="text-[13px] text-muted">
                  {step.approvers.length ? step.approvers.map((a) => apart(a.name)).join(" · ") : t("administrators")}
                </span>
                {reviews.map((r) => (
                  <span key={`${r.name}${r.at}`} className="flex flex-wrap items-center gap-2 text-[13px]">
                    <Badge tone={r.decision === "approve" ? "good" : "bad"}>{t(`decisions.${r.decision}`)}</Badge>
                    {r.name}
                    <time className="text-muted" dateTime={r.at} title={full(r.at)}>
                      {ago(r.at)}
                    </time>
                    {r.comment && <span className="w-full text-muted">{r.comment}</span>}
                  </span>
                ))}
              </li>
            );
          })}
        </ol>
      </Setting>
      {asking && (
        <Drawer
          open
          onClose={close}
          title={t(asking)}
          description={asking === "glass" ? t("glassText") : t("reviewText")}
        >
          <form onSubmit={submit}>
            <Field
              label={asking === "glass" ? t("why") : t("comment")}
              {...(asking !== "glass" && { optional: common("optional") })}
            >
              <Textarea name="words" maxLength={500} {...(asking === "glass" && { required: true, minLength: 10 })} />
            </Field>
            <DialogActions onCancel={close}>
              <Button
                type="submit"
                look={asking === "approve" ? "primary" : "danger"}
                busy={review.isPending || glass.isPending}
              >
                {t(asking)}
              </Button>
            </DialogActions>
          </form>
        </Drawer>
      )}
    </Page>
  );
}
