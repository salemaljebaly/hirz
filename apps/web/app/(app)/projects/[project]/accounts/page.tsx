"use client";
import { contract } from "@hirz/contracts";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AccountForm } from "@/components/accounts/form";
import { FoundAccounts } from "@/components/accounts/found";
import { AccountList } from "@/components/accounts/list";
import { LiveSession, type Started } from "@/components/accounts/live";
import { SessionList } from "@/components/accounts/sessions";
import { TemplateList } from "@/components/accounts/templates";
import { Button } from "@/components/ui/button";
import { Badge, Page } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useView } from "@/lib/use-view";

export default function AccountsPage() {
  return (
    <Suspense>
      <Accounts />
    </Suspense>
  );
}

function Accounts() {
  const t = useTranslations("accounts");
  const project = useProject();
  const manage = project.can("sessions.manage");
  const [view, setView] = useView<"accounts" | "sessions" | "templates" | "found">("accounts");
  const [adding, setAdding] = useState(false);
  const [started, setStarted] = useState<Started>();
  const result = useApi(contract.accounts.list, { project: project.slug }, { refetchInterval: 15_000 });
  if (started) return <LiveSession {...started} onClose={() => setStarted(undefined)} />;
  const items = result.data?.items ?? [];
  const running = items.reduce((sum, one) => sum + one.running, 0);
  const add = manage && (
    <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
      {t("add")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={items.length > 0 && view === "accounts" && add}>
      <Tabs
        label={t("title")}
        value={view}
        onChange={setView}
        tabs={[
          { value: "accounts", title: t("title") },
          {
            value: "sessions",
            title: (
              <>
                {t("sessions")}
                {running > 0 && <Badge tone="good">{running}</Badge>}
              </>
            ),
          },
          ...(manage
            ? ([
                { value: "templates", title: t("templates") },
                { value: "found", title: t("found") },
              ] as const)
            : []),
        ]}
      >
        {view === "sessions" ? (
          <SessionList />
        ) : view === "templates" && manage ? (
          <TemplateList />
        ) : view === "found" && manage ? (
          <FoundAccounts />
        ) : (
          <AccountList result={result} add={add} onStart={setStarted} />
        )}
      </Tabs>
      {adding && <AccountForm onClose={() => setAdding(false)} />}
    </Page>
  );
}
