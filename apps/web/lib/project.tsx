"use client";
import { type Answer, contract } from "@hirz/contracts";
import type { ProjectAction } from "@hirz/permissions";
import { notFound, useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext } from "react";
import { Button } from "@/components/ui/button";
import { Empty, Skeleton } from "@/components/ui/parts";
import { useApi, useErrorText } from "./api";

type Project = Answer<typeof contract.projects.get>;
const ProjectContext = createContext<Project | null>(null);

export function ProjectGate({ children }: { children: ReactNode }) {
  const { project } = useParams<{ project: string }>();
  const { data, error, refetch } = useApi(contract.projects.get, { project });
  const text = useErrorText();
  const t = useTranslations("common");
  if (!project) notFound();
  if (error && !data)
    return <Empty title={text(error)} action={<Button onClick={() => refetch()}>{t("tryAgain")}</Button>} />;
  if (!data)
    return (
      <div className="grid gap-6" role="status" aria-label={t("loading")}>
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  return <ProjectContext value={data}>{children}</ProjectContext>;
}
export function useProject() {
  const project = useContext(ProjectContext);
  if (!project) throw new Error("useProject needs a ProjectGate above it.");
  return { ...project, can: (action: ProjectAction) => project.actions.includes(action) };
}
