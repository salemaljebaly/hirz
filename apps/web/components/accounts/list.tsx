"use client";
import { type AccountKind, accountKinds, contract } from "@hirz/contracts";
import { Ellipsis, Laptop, PencilLine, PlugZap, SquareTerminal, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { Place } from "@/components/place-fields";
import { AskForAccess } from "@/components/requests/ask";
import { Button, IconButton } from "@/components/ui/button";
import { CopyBlock } from "@/components/ui/copy";
import { Confirm, Dialog, DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Textarea } from "@/components/ui/field";
import { Letters } from "@/components/ui/gallery";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge } from "@/components/ui/parts";
import { RecordCard, Records } from "@/components/ui/record";
import { say } from "@/components/ui/toast";
import { useChange } from "@/lib/api";
import { useProject } from "@/lib/project";
import { apart } from "@/lib/text";
import { type Account, AccountForm } from "./form";
import type { Started } from "./live";

const inBrowser = (kind: AccountKind) => (accountKinds[kind].ways as readonly string[]).includes("browser");
const fromPrograms = (kind: AccountKind) => (accountKinds[kind].ways as readonly string[]).includes("program");
type Open = { what: "edit" | "remove" | "reason" | "computer" | "ask"; account: Account };

export function AccountList({
  result,
  add,
  onStart,
}: {
  result: { data: { items: Account[] } | undefined; error: unknown; refetch: () => unknown };
  add: ReactNode;
  onStart: (started: Started) => void;
}) {
  const t = useTranslations("accounts");
  const project = useProject();
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  return (
    <>
      <Records
        result={result}
        icon={<SquareTerminal />}
        empty={t("empty")}
        emptyText={add ? t("emptyText", { count: Object.keys(accountKinds).length }) : t("emptyReader")}
        action={add}
      >
        {(account) => (
          <AccountCard
            key={account.id}
            account={account}
            onOpen={(what) => setOpen({ what, account })}
            onStart={onStart}
          />
        )}
      </Records>
      {open?.what === "edit" && <AccountForm current={open.account} onClose={close} />}
      {open?.what === "remove" && <RemoveAccount account={open.account} onClose={close} />}
      {open?.what === "reason" && <Reason account={open.account} onClose={close} onStart={onStart} />}
      {open?.what === "computer" && <FromComputer account={open.account} onClose={close} />}
      {open?.what === "ask" && (
        <AskForAccess
          project={project.slug}
          first={{ environment: open.account.environment, path: open.account.path, wish: "sessions" }}
          onClose={close}
        />
      )}
    </>
  );
}

/** `lina@db.example.com`, as far as it is no secret. */
function whereOf({ kind, user, settings }: Account) {
  const { host, url, account, project, region, tenant } = settings as Record<string, string | undefined>;
  const at = host ?? (url && URL.canParse(url) ? new URL(url).host : (account ?? project ?? tenant ?? region ?? ""));
  return kind === "windows-ad" && user && !user.includes("@")
    ? `${user}@${settings.domain} · ${at}`
    : user
      ? `${user}@${at}`
      : at;
}

function AccountCard({
  account,
  onOpen,
  onStart,
}: {
  account: Account;
  onOpen: (what: Open["what"]) => void;
  onStart: (started: Started) => void;
}) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const project = useProject();
  const { title } = accountKinds[account.kind];
  const start = useChange(contract.accountSessions.start, {
    onDone: ({ session, token }) => onStart({ account, session, token }),
  });
  const check = useChange(contract.accounts.check, {
    onDone: (now) => {
      if (now.health === "works") say(t("works", { name: now.name }));
    },
  });
  const connect = () => {
    if (!inBrowser(account.kind)) onOpen("computer");
    else if (account.template.needsReason) onOpen("reason");
    else start.mutate({ project: project.slug, account: account.id, body: {} });
  };
  return (
    <RecordCard
      title={
        <>
          <Letters of={title} />
          <bdi>{account.name}</bdi>
        </>
      }
      badges={
        <>
          <Badge>{title}</Badge>
          {account.health === "broken" && <Badge tone="bad">{t("broken")}</Badge>}
          {account.running > 0 && <Badge tone="good">{t("running", { count: account.running })}</Badge>}
        </>
      }
      text={
        <>
          <Place of={account} />
          {" · "}
          <bdi dir="ltr" className="break-all">
            {whereOf(account)}
          </bdi>
          {account.description && ` · ${apart(account.description)}`}
        </>
      }
      actions={
        <>
          {account.mayStart ? (
            <Button
              size="sm"
              look="primary"
              icon={<SquareTerminal className="size-3.5" />}
              busy={start.isPending}
              onClick={connect}
              aria-label={t("connectOne", { name: account.name })}
            >
              {t("connect")}
            </Button>
          ) : (
            project.can("requests.create") && (
              <Button size="sm" onClick={() => onOpen("ask")}>
                {t("ask")}
              </Button>
            )
          )}
          {((account.mayStart && fromPrograms(account.kind) && inBrowser(account.kind)) || account.mayManage) && (
            <Menu
              trigger={
                <IconButton label={common("moreFor", { name: account.name })} icon={<Ellipsis className="size-4" />} />
              }
            >
              {account.mayStart && fromPrograms(account.kind) && (
                <MenuItem icon={<Laptop />} onSelect={() => onOpen("computer")}>
                  {t("fromComputer")}
                </MenuItem>
              )}
              {account.mayManage && (
                <>
                  <MenuItem
                    icon={<PlugZap />}
                    onSelect={() => check.mutate({ project: project.slug, account: account.id })}
                  >
                    {t("check")}
                  </MenuItem>
                  <MenuItem icon={<PencilLine />} onSelect={() => onOpen("edit")}>
                    {common("edit")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem danger icon={<Trash2 />} onSelect={() => onOpen("remove")}>
                    {common("remove")}
                  </MenuItem>
                </>
              )}
            </Menu>
          )}
        </>
      }
    >
      {account.problem && (
        <p className="text-[13px] text-bad">
          <bdi>{account.problem}</bdi>
        </p>
      )}
      {account.mayManage && account.exposed > 0 && (
        <p className="text-[13px] text-warn">{t("exposed", { count: account.exposed })}</p>
      )}
    </RecordCard>
  );
}

function Reason({
  account,
  onClose,
  onStart,
}: {
  account: Account;
  onClose: () => void;
  onStart: (started: Started) => void;
}) {
  const t = useTranslations("accounts");
  const project = useProject();
  const start = useChange(contract.accountSessions.start, {
    onDone: ({ session, token }) => {
      onClose();
      onStart({ account, session, token });
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason")).trim();
    start.mutate({ project: project.slug, account: account.id, body: { reason } });
  };
  return (
    <Dialog open onClose={onClose} title={t("connectOne", { name: account.name })} description={t("reasonText")}>
      <form onSubmit={submit}>
        <Field label={t("reason")}>
          <Textarea name="reason" required maxLength={1000} rows={2} />
        </Field>
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={start.isPending}>
            {t("connect")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** What comes after `--` is a program that finds its way by itself. */
const programs: Partial<Record<AccountKind, string>> = {
  ssh: "scp report.pdf {name}:/tmp/",
  postgresql: "pg_dump {url}",
  "aws-iam": "aws s3 ls",
  "azure-cli": "az group list",
  "gcp-service-account": "gcloud projects list",
  kubernetes: "kubectl get pods",
};
function FromComputer({ account, onClose }: { account: Account; onClose: () => void }) {
  const t = useTranslations("accounts");
  const words = useTranslations("secrets.connect");
  const project = useProject();
  const own = `hirz connect ${account.name}`;
  const program = programs[account.kind];
  const steps = [
    { title: words("install"), code: "npm install -g @hirz/cli" },
    { title: words("signIn"), code: `hirz login --server ${location.origin}\nhirz link ${project.slug}` },
    { title: t("open"), code: own },
    ...(program ? [{ title: t("withProgram"), code: `${own} -- ${program.replace("{name}", account.name)}` }] : []),
  ];
  return (
    <Drawer open wide onClose={onClose} title={t("connectOne", { name: account.name })} description={t("computerText")}>
      <ol className="grid gap-4">
        {steps.map((step, i) => (
          <li key={step.code} className="grid gap-1.5">
            <span className="font-medium">
              {i + 1}. {step.title}
            </span>
            <CopyBlock value={step.code} />
          </li>
        ))}
      </ol>
    </Drawer>
  );
}

function RemoveAccount({ account, onClose }: { account: Account; onClose: () => void }) {
  const t = useTranslations("accounts");
  const common = useTranslations("common");
  const project = useProject();
  const remove = useChange(contract.accounts.delete, { onDone: onClose });
  return (
    <Confirm
      open
      onClose={onClose}
      title={common("removeOne", { name: account.name })}
      description={t("removeText", { count: account.running })}
      action={common("remove")}
      busy={remove.isPending}
      onConfirm={() => remove.mutate({ project: project.slug, account: account.id })}
    />
  );
}
