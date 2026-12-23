"use client";
import { contract } from "@hirz/contracts";
import {
  ChevronDown,
  CopyPlus,
  Download,
  FileKey2,
  FolderPlus,
  GitCompare,
  Import,
  Plus,
  Terminal,
  Upload,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AddSecrets } from "@/components/secrets/add";
import { ConnectApp } from "@/components/secrets/connect";
import { EnvironmentTable } from "@/components/secrets/environment-table";
import { ExportFile } from "@/components/secrets/export";
import { FolderRow, NewFolder } from "@/components/secrets/folders";
import { Imports } from "@/components/secrets/imports";
import { Matrix } from "@/components/secrets/matrix";
import { usePlace } from "@/components/secrets/place";
import { Replicate } from "@/components/secrets/replicate";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Page } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { Advanced } from "@/lib/advanced";
import { useApi } from "@/lib/api";
import { useProject } from "@/lib/project";

type Panel = "add" | "file" | "keep" | "connect" | "export" | "folder" | "imports" | "replicate" | null;

function Secrets() {
  const t = useTranslations("secrets");
  const project = useProject();
  const place = usePlace();
  const { environment, path, go } = place;
  const [panel, setPanel] = useState<Panel>(null);
  const close = () => setPanel(null);
  const { data: folders } = useApi(
    contract.folders.list,
    {
      project: project.slug,
      query: { environment: (environment ?? project.environments[0])?.slug ?? "", path },
    },
    { enabled: !!project.environments.length },
  );
  const tabs = [
    {
      value: "",
      title: (
        <>
          <GitCompare className="size-3.5" aria-hidden />
          {t("allEnvironments")}
        </>
      ),
    },
    ...project.environments.map((e) => ({ value: e.slug, title: e.name })),
  ];
  return (
    <Page
      title={project.name}
      {...(project.description && { description: project.description })}
      actions={
        <>
          <Button icon={<Terminal className="size-4" />} onClick={() => setPanel("connect")}>
            {t("connect.button")}
          </Button>
          {project.can("secrets.write") && (
            <div className="flex">
              <Button
                look="primary"
                className="rounded-e-none"
                icon={<Plus className="size-4" />}
                onClick={() => setPanel("add")}
              >
                {t("add.button")}
              </Button>
              <Menu
                trigger={
                  <Button
                    look="primary"
                    className="rounded-s-none border-s border-on-strong/25 px-2"
                    aria-label={t("moreWays")}
                    icon={<ChevronDown className="size-4" />}
                  />
                }
              >
                <MenuItem icon={<Upload />} onSelect={() => setPanel("file")}>
                  {t("fromFile")}
                </MenuItem>
                <MenuItem icon={<FileKey2 />} onSelect={() => setPanel("keep")}>
                  {t("keepFile")}
                </MenuItem>
                <MenuItem icon={<Download />} onSelect={() => setPanel("export")}>
                  {t("export.button")}
                </MenuItem>
                <MenuSeparator />
                {project.can("folders.manage") && (
                  <MenuItem icon={<FolderPlus />} onSelect={() => setPanel("folder")}>
                    {t("folders.new")}
                  </MenuItem>
                )}
                <Advanced>
                  {project.can("imports.manage") && (
                    <MenuItem icon={<Import />} onSelect={() => setPanel("imports")}>
                      {t("imports.button")}
                    </MenuItem>
                  )}
                  <MenuItem icon={<CopyPlus />} onSelect={() => setPanel("replicate")}>
                    {t("replicate.button")}
                  </MenuItem>
                </Advanced>
              </Menu>
            </div>
          )}
        </>
      }
    >
      <Tabs
        label={t("environments")}
        value={environment?.slug ?? ""}
        onChange={(slug) => go({ environment: slug || null })}
        tabs={tabs}
      />
      <FolderRow folders={folders?.items ?? []} />
      {environment ? (
        <EnvironmentTable key={`${environment.id}${path}`} environment={environment} onAdd={() => setPanel("add")} />
      ) : (
        <Matrix onAdd={() => setPanel("add")} />
      )}
      {panel === "add" && <AddSecrets onClose={close} />}
      {panel === "file" && <AddSecrets onClose={close} way="read" />}
      {panel === "keep" && <AddSecrets onClose={close} way="keep" />}
      {panel === "connect" && <ConnectApp onClose={close} />}
      {panel === "export" && <ExportFile onClose={close} />}
      {panel === "folder" && <NewFolder onClose={close} />}
      {panel === "imports" && <Imports onClose={close} />}
      {panel === "replicate" && <Replicate onClose={close} />}
    </Page>
  );
}
export default function SecretsPage() {
  return (
    <Suspense>
      <Secrets />
    </Suspense>
  );
}
