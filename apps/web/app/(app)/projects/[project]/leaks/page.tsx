"use client";
import { contract } from "@hirz/contracts";
import { FolderGit2, ScanSearch } from "lucide-react";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AddRepositories } from "@/components/leaks/add";
import { Findings } from "@/components/leaks/findings";
import { Repositories } from "@/components/leaks/repositories";
import { Button } from "@/components/ui/button";
import { Badge, Empty, Page, Skeleton } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useView } from "@/lib/use-view";

export default function LeaksPage() {
  return (
    <Suspense>
      <Leaks />
    </Suspense>
  );
}

function Leaks() {
  const t = useTranslations("leaks");
  const text = useErrorText();
  const project = useProject();
  const [view, setView] = useView<"findings" | "repositories">("findings");
  const [only, setOnly] = useState<string>();
  const [adding, setAdding] = useState(false);
  const { data, error } = useApi(
    contract.repositories.list,
    { project: project.slug },
    {
      refetchInterval: (now) =>
        now?.items.some(({ state }) => state === "new" || state === "reading") ? 2000 : 15_000,
    },
  );
  if (error && !data) return <Empty title={text(error)} />;
  if (!data) return <Skeleton className="h-64 rounded-xl" />;
  const open = data.items.reduce((sum, one) => sum + one.open, 0);
  const add = project.can("scanning.manage") && (
    <Button look="primary" icon={<FolderGit2 className="size-4" />} onClick={() => setAdding(true)}>
      {t("add")}
    </Button>
  );
  return (
    <Page title={t("title")} description={t("text")} actions={data.items.length > 0 && add}>
      {data.items.length === 0 ? (
        <Empty icon={<ScanSearch />} title={t("empty")} action={add}>
          {t("emptyText")}
        </Empty>
      ) : (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={[
            {
              value: "findings",
              title: (
                <>
                  {t("findings")}
                  {open > 0 && <Badge tone="bad">{open}</Badge>}
                </>
              ),
            },
            { value: "repositories", title: t("repositories") },
          ]}
        >
          {view === "findings" ? (
            <Findings repositories={data.items} only={only} onOnly={setOnly} />
          ) : (
            <Repositories
              items={data.items}
              onOpen={(id) => {
                setOnly(id);
                setView("findings");
              }}
            />
          )}
        </Tabs>
      )}
      {adding && <AddRepositories onClose={() => setAdding(false)} />}
    </Page>
  );
}
