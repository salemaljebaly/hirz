"use client";
import { type Answer, contract } from "@hirz/contracts";
import { Eye, Link2, MessageSquareLock, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field";
import { Badge, Empty, Notice, Page } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Table } from "@/components/ui/table";
import { complain } from "@/components/ui/toast";
import { call, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { newLinkKey, openFromLink, sealForLink } from "@/lib/seal";

type Share = Answer<typeof contract.shares.list>["items"][number];
const minutes = { hour: 60, day: 1440, week: 10_080, month: 43_200 };
/** The key to an answer stays in this browser: the server never has it. */
const keyName = (id: string) => `hirz-request/${id}`;

export default function SharesPage() {
  const t = useTranslations("shares");
  const text = useErrorText();
  const { ago } = useDates();
  const { data, error, isPending, refetch } = useApi(contract.shares.list);
  const [making, setMaking] = useState<"send" | "request">();
  const [answer, setAnswer] = useState<string>();
  const end = useChange(contract.shares.delete);
  const read = async (share: Share) => {
    const key = localStorage.getItem(keyName(share.id));
    if (!key) return complain(t("otherBrowser"));
    try {
      const { content } = await call(contract.shares.answer, { share: share.id });
      setAnswer(content ? await openFromLink(content, key) : "");
    } catch (problem) {
      complain(text(problem));
    }
  };
  const actions = (
    <>
      <Button icon={<MessageSquareLock className="size-4" />} onClick={() => setMaking("request")}>
        {t("request")}
      </Button>
      <Button look="primary" icon={<Link2 className="size-4" />} onClick={() => setMaking("send")}>
        {t("send")}
      </Button>
    </>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={!!data?.items.length && actions}>
      <Table<Share>
        label={t("title")}
        rows={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isPending}
        error={error && !data ? text(error) : undefined}
        onRetry={() => void refetch()}
        empty={
          <Empty icon={<Link2 />} title={t("emptyTitle")} action={actions}>
            {t("emptyText")}
          </Empty>
        }
        columns={[
          {
            key: "title",
            title: t("name"),
            className: "w-full",
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {row.title || t("untitled")}
                {row.hasPassword && <Badge>{t("password")}</Badge>}
                {row.membersOnly && <Badge>{t("membersOnly")}</Badge>}
              </span>
            ),
          },
          {
            key: "kind",
            title: t("kind"),
            className: "whitespace-nowrap",
            cell: (row) =>
              row.kind === "send" ? (
                <Badge>{t("sent")}</Badge>
              ) : row.answered ? (
                <Badge tone="good">{t("answered")}</Badge>
              ) : (
                <Badge tone="info">{t("waiting")}</Badge>
              ),
          },
          {
            key: "views",
            title: t("views"),
            cell: (row) => (row.kind === "request" ? "–" : (row.viewsLeft ?? "∞")),
          },
          {
            key: "ends",
            title: t("ends"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => ago(row.expiresAt),
          },
          {
            key: "actions",
            title: "",
            end: true,
            cell: (row) => (
              <div className="flex justify-end">
                {row.answered && (
                  <IconButton label={t("read")} icon={<Eye className="size-4" />} onClick={() => read(row)} />
                )}
                <IconButton
                  label={t("end")}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => end.mutate({ share: row.id })}
                />
              </div>
            ),
          },
        ]}
      />
      {making && <NewShare kind={making} onClose={() => setMaking(undefined)} />}
      <Dialog open={answer !== undefined} onClose={() => setAnswer(undefined)} title={t("answer")}>
        <CopyBlock value={answer ?? ""} />
      </Dialog>
    </Page>
  );
}

function NewShare({ kind, onClose }: { kind: "send" | "request"; onClose: () => void }) {
  const t = useTranslations("shares");
  const common = useTranslations("common");
  const [duration, setDuration] = useState<keyof typeof minutes>("day");
  const [membersOnly, setMembersOnly] = useState(false);
  const [link, setLink] = useState<string>();
  const create = useChange(contract.shares.create);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const key = newLinkKey();
    try {
      const share = await create.mutateAsync({
        body: {
          kind,
          title: f.title ?? "",
          minutes: minutes[duration],
          membersOnly,
          ...(f.password && { password: f.password }),
          ...(kind === "send" && {
            content: await sealForLink(f.content!, key),
            views: f.views ? Number(f.views) : null,
          }),
        },
      });
      if (kind === "request") localStorage.setItem(keyName(share.id), key);
      setLink(`${location.origin}/s/${share.id}#${key}`);
    } catch {}
  };
  if (link) {
    return (
      <Dialog open onClose={onClose} title={t("ready")} description={t("readyText")}>
        <CopyBlock value={link} label={t("copyLink")} />
        <div className="mt-6 flex justify-end">
          <Button look="primary" onClick={onClose}>
            {common("done")}
          </Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title={t(kind)} description={kind === "send" ? t("sendText") : t("requestText")}>
      <form onSubmit={submit} className="grid gap-4">
        {kind === "send" && (
          <Field label={t("content")}>
            <Textarea
              name="content"
              required
              autoFocus
              dir="ltr"
              spellCheck={false}
              className="font-mono text-[13px]"
            />
          </Field>
        )}
        <Field label={t("label")} optional={common("optional")} hint={t("labelHint")}>
          <Input name="title" maxLength={100} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label={t("lasts")}>
            <Select
              label={t("lasts")}
              value={duration}
              onChange={setDuration}
              options={(Object.keys(minutes) as (keyof typeof minutes)[]).map((d) => ({
                value: d,
                label: t(`durations.${d}`),
              }))}
            />
          </Field>
          {kind === "send" && (
            <Field label={t("opens")}>
              <Input name="views" type="number" min={1} max={100} defaultValue={1} dir="ltr" />
            </Field>
          )}
        </div>
        <Field label={t("password")} optional={common("optional")}>
          <Input name="password" type="password" minLength={4} maxLength={200} autoComplete="new-password" dir="ltr" />
        </Field>
        <Checkbox label={t("onlyMembers")} checked={membersOnly} onCheckedChange={setMembersOnly} />
        <Notice>{t("sealed")}</Notice>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {t("make")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
