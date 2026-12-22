"use client";
import { contract } from "@hirz/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint, KeyRound, Monitor, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { Mails } from "@/components/account/mails";
import { AuthForm } from "@/components/auth-form";
import { SetUpSecondFactor } from "@/components/second-factor";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Code, Page, Setting } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { complain, say } from "@/components/ui/toast";
import { useApi, useChange } from "@/lib/api";
import { auth } from "@/lib/auth";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";

export default function AccountPage() {
  const t = useTranslations("account");
  return (
    <Page title={t("title")}>
      <Profile />
      <SecondFactor />
      <Passkeys />
      <Tokens />
      <Mails />
      <Sessions />
    </Page>
  );
}
const useAuthList = <T,>(name: string, load: () => Promise<{ data: T | null }>) =>
  useQuery({ queryKey: ["auth", name], queryFn: async () => (await load()).data });

function Profile() {
  const t = useTranslations("account");
  const common = useTranslations("common");
  const { actor } = useSession();
  const queries = useQueryClient();
  const [changing, setChanging] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { error } = await auth.updateUser({
      name: String(new FormData(event.currentTarget).get("name")),
    });
    if (error) return complain(t("failed"));
    say(common("saved"));
    await queries.invalidateQueries();
  };
  return (
    <form onSubmit={submit}>
      <Setting
        title={t("profile")}
        footer={
          <>
            <Button size="sm" onClick={() => setChanging(true)}>
              {t("changePassword")}
            </Button>
            <Button size="sm" type="submit" look="primary">
              {common("save")}
            </Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={common("name")}>
            <Input name="name" defaultValue={actor.name} required maxLength={100} />
          </Field>
          <Field label={t("email")}>
            <Input value={actor.email ?? ""} readOnly dir="ltr" />
          </Field>
        </div>
      </Setting>
      <Dialog open={changing} onClose={() => setChanging(false)} title={t("changePassword")}>
        <AuthForm
          title=""
          description={t("passwordText")}
          action={t("changePassword")}
          onSubmit={async ({ current = "", next = "" }) => {
            const result = await auth.changePassword({
              currentPassword: current,
              newPassword: next,
              revokeOtherSessions: true,
            });
            if (result.error) return result;
            say(t("passwordChanged"));
            setChanging(false);
          }}
        >
          <Field label={t("currentPassword")}>
            <Input name="current" type="password" required autoComplete="current-password" dir="ltr" />
          </Field>
          <Field label={t("newPassword")}>
            <Input
              name="next"
              type="password"
              required
              minLength={10}
              maxLength={200}
              autoComplete="new-password"
              dir="ltr"
            />
          </Field>
        </AuthForm>
      </Dialog>
    </form>
  );
}

function SecondFactor() {
  const t = useTranslations("account.second");
  const { actor } = useSession();
  const queries = useQueryClient();
  const [open, setOpen] = useState<"on" | "off">();
  const close = () => setOpen(undefined);
  return (
    <Setting
      title={
        <span className="flex items-center gap-2">
          {t("title")}
          <Badge tone={actor.secondFactor ? "good" : "neutral"}>{actor.secondFactor ? t("isOn") : t("isOff")}</Badge>
        </span>
      }
      description={t("text")}
      footer={
        <Button
          size="sm"
          look={actor.secondFactor ? "danger" : "primary"}
          onClick={() => setOpen(actor.secondFactor ? "off" : "on")}
        >
          {actor.secondFactor ? t("turnOff") : t("setUp")}
        </Button>
      }
    >
      <Dialog open={open === "on"} onClose={close} title="">
        <SetUpSecondFactor onDone={close} />
      </Dialog>
      <Dialog open={open === "off"} onClose={close} title={t("turnOff")}>
        <AuthForm
          title=""
          description={t("offText")}
          action={t("turnOff")}
          look="secondary"
          onSubmit={async ({ password = "" }) => {
            const result = await auth.twoFactor.disable({ password });
            if (result.error) return result;
            await queries.invalidateQueries();
            close();
          }}
        >
          <Field label={t("password")}>
            <Input name="password" type="password" required autoComplete="current-password" dir="ltr" />
          </Field>
        </AuthForm>
      </Dialog>
    </Setting>
  );
}

function Passkeys() {
  const t = useTranslations("account.passkeys");
  const { day } = useDates();
  const { data, refetch } = useAuthList("passkeys", () => auth.passkey.listUserPasskeys());
  const add = async () => {
    const result = await auth.passkey.addPasskey({ name: new Date().toISOString().slice(0, 10) });
    if (result?.error) complain(t("failed"));
    await refetch();
  };
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        <Button size="sm" icon={<Plus className="size-4" />} onClick={add}>
          {t("add")}
        </Button>
      }
    >
      {!!data?.length && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.map((key) => (
            <li key={key.id} className="flex items-center gap-3 px-3 py-2">
              <Fingerprint className="size-4 text-muted" aria-hidden />
              {key.name || t("unnamed")}
              <span className="text-[13px] text-muted">{day(new Date(key.createdAt).toISOString())}</span>
              <span className="ms-auto">
                <IconButton
                  label={t("remove")}
                  icon={<Trash2 className="size-4" />}
                  onClick={async () => {
                    await auth.passkey.deletePasskey({ id: key.id });
                    await refetch();
                  }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Setting>
  );
}

function Tokens() {
  const t = useTranslations("account.tokens");
  const common = useTranslations("common");
  const { ago } = useDates();
  const { data } = useApi(contract.tokens.list);
  const [making, setMaking] = useState(false);
  const [days, setDays] = useState("90");
  const create = useChange(contract.tokens.create);
  const revoke = useChange(contract.tokens.revoke);
  const close = () => {
    setMaking(false);
    create.reset();
  };
  return (
    <Setting
      title={t("title")}
      description={t("text")}
      footer={
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setMaking(true)}>
          {t("new")}
        </Button>
      }
    >
      {!!data?.items.length && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {data.items.map((token) => (
            <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <KeyRound className="size-4 text-muted" aria-hidden />
              <span className="font-medium">{token.name}</span>
              <Code className="text-muted">{token.hint}…</Code>
              <span className="text-[13px] text-muted">
                {token.lastUsedAt ? t("used", { when: ago(token.lastUsedAt) }) : t("neverUsed")}
                {token.expiresAt && ` · ${t("ends", { when: ago(token.expiresAt) })}`}
              </span>
              <span className="ms-auto">
                <IconButton
                  label={t("revoke", { name: token.name })}
                  icon={<Trash2 className="size-4" />}
                  onClick={() => revoke.mutate({ token: token.id })}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={making}
        onClose={close}
        title={create.data ? t("ready") : t("new")}
        description={create.data ? t("readyText") : t("newText")}
      >
        {create.data ? (
          <>
            <CopyBlock value={create.data.token} />
            <div className="mt-6 flex justify-end">
              <Button look="primary" onClick={close}>
                {common("done")}
              </Button>
            </div>
          </>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate({
                body: {
                  name: String(new FormData(event.currentTarget).get("name")),
                  days: Number(days),
                },
              });
            }}
          >
            <Field label={common("name")}>
              <Input name="name" required maxLength={100} placeholder={t("placeholder")} autoFocus />
            </Field>
            <Field label={t("lasts")}>
              <Select
                label={t("lasts")}
                value={days}
                onChange={setDays}
                options={["7", "30", "90", "365"].map((value) => ({
                  value,
                  label: t("days", { days: Number(value) }),
                }))}
              />
            </Field>
            <DialogActions onCancel={close}>
              <Button type="submit" look="primary" busy={create.isPending}>
                {common("create")}
              </Button>
            </DialogActions>
          </form>
        )}
      </Dialog>
    </Setting>
  );
}

function Sessions() {
  const t = useTranslations("account.sessions");
  const { ago } = useDates();
  const { data, refetch } = useAuthList("sessions", () => auth.listSessions());
  const { data: own } = useAuthList("own", () => auth.getSession());
  const endAll = async () => {
    await auth.revokeOtherSessions();
    say(t("ended"));
    await refetch();
  };
  return (
    <Setting
      title={t("title")}
      footer={
        !!data &&
        data.length > 1 && (
          <Button size="sm" onClick={endAll}>
            {t("endOthers")}
          </Button>
        )
      }
    >
      <ul className="divide-y divide-line rounded-lg border border-line">
        {data?.map((session) => (
          <li key={session.id} className="flex flex-wrap items-center gap-x-3 px-3 py-2">
            <Monitor className="size-4 text-muted" aria-hidden />
            <span className="max-w-xs truncate" dir="ltr">
              {session.userAgent?.match(/(Edg|Chrome|Firefox|Safari)\/[\d]+/)?.[0].replace("/", " ") ?? t("unknown")}
            </span>
            <span dir="ltr" className="text-[13px] text-muted">
              {session.ipAddress}
            </span>
            <span className="text-[13px] text-muted">{ago(new Date(session.updatedAt).toISOString())}</span>
            {session.id === own?.session.id && (
              <Badge tone="good" className="ms-auto">
                {t("this")}
              </Badge>
            )}
          </li>
        ))}
      </ul>
    </Setting>
  );
}
