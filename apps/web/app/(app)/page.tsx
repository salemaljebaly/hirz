"use client";
import { contract } from "@hirz/contracts";
import { Boxes, FolderInput, Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, Suspense, useState } from "react";
import { Button, buttonStyle } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Badge, Card, Empty, Page, Skeleton } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox } from "@/components/ui/table";
import { fieldProblem, useApi, useChange, useErrorText } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useSession } from "@/lib/session";

function Projects() {
  const t = useTranslations("projects");
  const common = useTranslations("common");
  const router = useRouter();
  const params = useSearchParams();
  const text = useErrorText();
  const { ago } = useDates();
  const { can } = useSession();
  const [search, setSearch] = useState("");
  const [deleted, setDeleted] = useState(false);
  const { data, error, isPending, refetch } = useApi(
    contract.projects.list,
    deleted ? { query: { deleted: true } } : undefined,
  );
  const restore = useChange(contract.projects.restore, { onDone: () => setDeleted(false) });
  const shown = data?.items.filter((p) => `${p.name} ${p.slug}`.toLowerCase().includes(search.toLowerCase())) ?? [];
  const add = can("projects.create") && (
    <>
      <Link href="/migrate" className={buttonStyle()}>
        <FolderInput className="size-4" aria-hidden />
        {t("moveHere")}
      </Link>
      <Button look="primary" icon={<Plus className="size-4" />} onClick={() => router.push("/?new=1")}>
        {t("new")}
      </Button>
    </>
  );
  return (
    <Page
      title={deleted ? t("deletedTitle") : t("title")}
      {...(deleted && { description: t("deletedDescription") })}
      actions={!deleted && !!data?.items.length && add}
    >
      {(!!data?.items.length || deleted) && (
        <div className="flex flex-wrap items-center gap-2">
          {!deleted && (
            <SearchBox value={search} onChange={setSearch} label={t("search")} className="grow sm:max-w-xs" />
          )}
          <Button look="ghost" size="sm" onClick={() => setDeleted(!deleted)}>
            {deleted ? common("back") : t("showDeleted")}
          </Button>
        </div>
      )}
      {error ? (
        <Empty title={text(error)} action={<Button onClick={() => refetch()}>{common("tryAgain")}</Button>} />
      ) : isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-32 rounded-xl" />
          ))}
        </div>
      ) : !data.items.length ? (
        deleted ? (
          <Empty title={t("noneDeleted")} />
        ) : (
          <Empty icon={<Boxes />} title={t("emptyTitle")} action={add}>
            {can("projects.create") ? t("emptyText") : t("emptyMember")}
          </Empty>
        )
      ) : !shown.length ? (
        <Empty title={t("noMatch")} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((project) => (
            <li key={project.id}>
              <Card className="relative grid h-full content-between gap-5 p-4 transition-colors hover:border-line-strong">
                <div className="grid gap-0.5">
                  {deleted ? (
                    <h2 className="font-semibold">{project.name}</h2>
                  ) : (
                    <Link href={`/projects/${project.slug}`} className="font-semibold after:absolute after:inset-0">
                      {project.name}
                    </Link>
                  )}
                  <p className="line-clamp-2 text-muted">
                    {project.description || <span dir="ltr">{project.slug}</span>}
                  </p>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {project.environments.slice(0, 4).map((e) => (
                      <Badge key={e.id}>
                        <span dir="ltr">{e.slug}</span>
                      </Badge>
                    ))}
                    {project.environments.length > 4 && <Badge>+{project.environments.length - 4}</Badge>}
                  </div>
                  {deleted ? (
                    <Button
                      size="sm"
                      icon={<RotateCcw className="size-3.5" />}
                      busy={restore.isPending}
                      onClick={() => restore.mutate({ project: project.id })}
                    >
                      {t("restore")}
                    </Button>
                  ) : (
                    <span className="text-[12px] whitespace-nowrap text-faint">{ago(project.createdAt)}</span>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {params.get("new") && <NewProject onClose={() => router.replace("/")} />}
    </Page>
  );
}

const blank = "-";

function NewProject({ onClose }: { onClose: () => void }) {
  const t = useTranslations("projects");
  const { can } = useSession();
  const { data: templates } = useApi(contract.templates.list, {}, { enabled: can("templates.read") });
  const [template, setTemplate] = useState(blank);
  const common = useTranslations("common");
  const router = useRouter();
  const create = useChange(contract.projects.create, {
    onDone: (project) => router.replace(`/projects/${project.slug}`),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { name, description } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    create.mutate({ body: { name: name!, description, ...(template !== blank && { template }) } });
  };
  return (
    <Drawer open onClose={onClose} title={t("new")} description={t("newText")}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label={common("name")} error={fieldProblem(create.error, "name")}>
          <Input name="name" required maxLength={100} autoFocus placeholder={t("namePlaceholder")} />
        </Field>
        <Field label={t("description")} optional={common("optional")}>
          <Input name="description" maxLength={500} />
        </Field>
        {!!templates?.items.length && (
          <Field label={t("template")} hint={templates.items.find((item) => item.id === template)?.description}>
            <Select
              label={t("template")}
              value={template}
              onChange={setTemplate}
              options={[
                { value: blank, label: t("blank") },
                ...templates.items.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </Field>
        )}
        <DialogActions onCancel={onClose}>
          <Button type="submit" look="primary" busy={create.isPending}>
            {common("create")}
          </Button>
        </DialogActions>
      </form>
    </Drawer>
  );
}
export default function ProjectsPage() {
  return (
    <Suspense>
      <Projects />
    </Suspense>
  );
}
