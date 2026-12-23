"use client";
import { type Answer, contract, largestFile } from "@hirz/contracts";
import {
  Download,
  Eye,
  EyeOff,
  FileUp,
  Import,
  KeyRound,
  MoreHorizontal,
  PencilLine,
  Plus,
  Trash2,
  Undo2,
  UserRound,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "@/components/ui/button";
import { Copy } from "@/components/ui/copy";
import { control, Input } from "@/components/ui/field";
import { FileName } from "@/components/ui/file";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { Badge, Empty } from "@/components/ui/parts";
import { SearchBox, Table } from "@/components/ui/table";
import { complain, say } from "@/components/ui/toast";
import { call, useApi, useChange, useErrorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { type GivenFile, readFile, saveHeld } from "@/lib/files";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { SecretDetails } from "./details";
import { usePlace } from "./place";

export type SecretRow = Answer<typeof contract.secrets.list>["items"][number];
type Draft = { value?: string; deleted?: boolean; file?: GivenFile };

/**
 * The secrets of one folder in one environment. Edits wait at the bottom of the
 * page and are saved together as one commit.
 */
export function EnvironmentTable({
  environment,
  onAdd,
}: {
  environment: { id: string; slug: string; name: string };
  onAdd: () => void;
}) {
  const t = useTranslations("secrets");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { path, find } = usePlace();
  const { ago, full } = useDates();
  const at = { environment: environment.slug, path };
  const list = useApi(contract.secrets.list, {
    project: project.slug,
    query: { ...at, personal: true, resolve: true },
  });
  const [search, setSearch] = useState(find);
  useEffect(() => setSearch(find), [find]);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [message, setMessage] = useState("");
  const [details, setDetails] = useState<SecretRow>();
  const write = useChange(contract.secrets.write);
  const remove = useChange(contract.secrets.delete);
  const changes = Object.entries(drafts);
  const mayWrite = project.can("secrets.write");

  useEffect(() => {
    if (!changes.length) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [changes.length]);

  const reveal = async (row: SecretRow) =>
    (
      await call(contract.secrets.get, {
        project: project.slug,
        name: row.name,
        query: {
          environment: row.environment,
          path: row.path,
          reveal: true,
          personal: row.personal,
        },
      })
    ).value ?? "";
  const show = async (row: SecretRow) => {
    try {
      const value = await reveal(row);
      setShown((now) => ({ ...now, [row.id]: value }));
      return value;
    } catch (error) {
      complain(text(error));
      return null;
    }
  };
  const hide = (row: SecretRow) => setShown(({ [row.id]: _, ...rest }) => rest);
  const edit = async (row: SecretRow) => {
    const value = shown[row.id] ?? (await show(row));
    if (value !== null) setDrafts((now) => ({ ...now, [row.name]: { value } }));
  };
  const replaced = useRef<{ input: HTMLInputElement | null; name: string }>({ input: null, name: "" });
  const replace = async (chosen: File | undefined) => {
    if (!chosen) return;
    if (chosen.size > largestFile) return complain(t("add.tooLargeToKeep"));
    const file = await readFile(chosen);
    setDrafts((now) => ({ ...now, [replaced.current.name]: { value: file.data, file } }));
  };
  const download = async (row: SecretRow) => {
    try {
      saveHeld(row.file!.name, await reveal(row));
    } catch (error) {
      complain(text(error));
    }
  };
  const undo = (name: string) => setDrafts(({ [name]: _, ...rest }) => rest);

  const rows = useMemo(
    () => (list.data?.items ?? []).filter((row) => row.name.toLowerCase().includes(search.trim().toLowerCase())),
    [list.data, search],
  );
  const save = async () => {
    const versions = new Map(list.data?.items.map((row) => [row.name, row.version]));
    const writes = changes
      .filter(([, draft]) => !draft.deleted)
      .map(([name, { value = "", file }]) => ({
        name,
        value,
        version: versions.get(name),
        ...(file && { file: { name: file.name } }),
      }));
    const names = changes.filter(([, draft]) => draft.deleted).map(([name]) => name);
    try {
      let waiting = false;
      if (writes.length)
        waiting = !!(
          await write.mutateAsync({
            project: project.slug,
            body: { ...at, message, secrets: writes },
          })
        ).request;
      if (names.length)
        waiting =
          !!(await remove.mutateAsync({ project: project.slug, body: { ...at, message, names } })).request || waiting;
      setDrafts({});
      setShown({});
      setMessage("");
      say(waiting ? t("sentForApproval") : common("saved"));
    } catch {}
  };

  const valueCell = (row: SecretRow) => {
    const draft = drafts[row.name];
    if (draft?.deleted) return <span className="text-bad">{t("willBeDeleted")}</span>;
    if (draft?.file ?? row.file) return <FileName file={(draft?.file ?? row.file)!} />;
    if (draft) {
      return (
        <textarea
          value={draft.value}
          aria-label={t("valueOf", { name: row.name })}
          rows={Math.min(8, draft.value!.split("\n").length)}
          dir="ltr"
          spellCheck={false}
          onChange={(event) => setDrafts((now) => ({ ...now, [row.name]: { value: event.target.value } }))}
          className={cn(control, "min-w-56 resize-y py-1.5 font-mono text-[13px]")}
        />
      );
    }
    const value = shown[row.id];
    if (value === undefined)
      return (
        <span aria-hidden className="tracking-widest text-faint">
          ••••••••
        </span>
      );
    return value ? (
      <pre
        dir="ltr"
        className="max-h-40 max-w-xl overflow-auto font-mono text-[13px] whitespace-pre-wrap break-all rtl:text-right"
      >
        {value}
      </pre>
    ) : (
      <span className="text-muted italic">{t("states.empty")}</span>
    );
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3 pb-20">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("searchNames")} className="grow sm:max-w-xs" />
        <span className="ms-auto text-[13px] text-muted" role="status">
          {list.data ? t("count", { count: rows.length }) : ""}
        </span>
      </div>
      <Table<SecretRow>
        label={t("tableLabel", { environment: environment.name })}
        rows={rows}
        rowKey={(row) => row.id + row.personal}
        loading={list.isPending}
        error={list.error && !list.data ? text(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={
          list.data?.items.length ? (
            <Empty title={t("noMatch")} />
          ) : (
            <Empty
              icon={<KeyRound />}
              title={t("emptyTitle")}
              action={
                mayWrite && (
                  <Button look="primary" icon={<Plus className="size-4" />} onClick={onAdd}>
                    {t("add.button")}
                  </Button>
                )
              }
            >
              {t("emptyText")}
            </Empty>
          )
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "align-top",
            cell: (row) => (
              <div className="flex min-h-8 min-w-44 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDetails(row)}
                  dir="ltr"
                  className={cn(
                    "max-w-md text-start font-mono text-[13px] font-medium break-all underline-offset-4 hover:underline",
                    drafts[row.name] && "text-brand",
                    drafts[row.name]?.deleted && "line-through",
                  )}
                >
                  {row.name}
                </button>
                {row.personal && (
                  <Badge tone="info">
                    <UserRound className="size-3" aria-hidden />
                    {t("personal")}
                  </Badge>
                )}
                {row.from && (
                  <Badge>
                    <Import className="size-3" aria-hidden />
                    <span dir="ltr">{row.from}</span>
                  </Badge>
                )}
                {row.tags.map((tag) => (
                  <Badge key={tag} tone="brand">
                    {tag}
                  </Badge>
                ))}
              </div>
            ),
          },
          {
            key: "value",
            title: t("value"),
            className: "w-full align-top",
            cell: (row) => <div className="flex min-h-8 items-center">{valueCell(row)}</div>,
          },
          {
            key: "updated",
            title: t("updated"),
            className: "align-top",
            cell: (row) => (
              <time
                dateTime={row.updatedAt}
                title={full(row.updatedAt)}
                className="flex min-h-8 items-center text-[13px] whitespace-nowrap text-muted"
              >
                {ago(row.updatedAt)}
              </time>
            ),
          },
          {
            key: "actions",
            title: <span className="sr-only">{common("more")}</span>,
            end: true,
            className: "align-top",
            cell: (row) => {
              if (drafts[row.name])
                return (
                  <IconButton
                    label={t("undo")}
                    icon={<Undo2 className="flip size-4" />}
                    onClick={() => undo(row.name)}
                  />
                );
              const visible = shown[row.id] !== undefined;
              return (
                <div className="flex justify-end">
                  {row.file ? (
                    <IconButton
                      label={t("download", { name: row.file.name })}
                      icon={<Download className="size-4" />}
                      onClick={() => download(row)}
                    />
                  ) : (
                    <>
                      <IconButton
                        label={visible ? t("hideValue", { name: row.name }) : t("showValue", { name: row.name })}
                        icon={visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        onClick={() => (visible ? hide(row) : show(row))}
                      />
                      <Copy value={() => reveal(row)} label={t("copyValue", { name: row.name })} />
                    </>
                  )}
                  <Menu trigger={<IconButton label={common("more")} icon={<MoreHorizontal className="size-4" />} />}>
                    {mayWrite &&
                      !row.from &&
                      !row.personal &&
                      (row.file ? (
                        <MenuItem
                          icon={<FileUp />}
                          onSelect={() => {
                            replaced.current.name = row.name;
                            replaced.current.input?.click();
                          }}
                        >
                          {t("replaceFile")}
                        </MenuItem>
                      ) : (
                        <MenuItem icon={<PencilLine />} onSelect={() => edit(row)}>
                          {t("editValue")}
                        </MenuItem>
                      ))}
                    <MenuItem icon={<KeyRound />} onSelect={() => setDetails(row)}>
                      {t("details.open")}
                    </MenuItem>
                    {project.can("secrets.delete") && !row.from && !row.personal && (
                      <>
                        <MenuSeparator />
                        <MenuItem
                          icon={<Trash2 />}
                          danger
                          onSelect={() => setDrafts((now) => ({ ...now, [row.name]: { deleted: true } }))}
                        >
                          {common("delete")}
                        </MenuItem>
                      </>
                    )}
                  </Menu>
                </div>
              );
            },
          },
        ]}
      />
      <input
        ref={(input) => {
          replaced.current.input = input;
        }}
        type="file"
        hidden
        onChange={(event) => {
          void replace(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {changes.length > 0 && (
        <section
          aria-label={t("unsaved", { count: changes.length })}
          className="fixed inset-x-4 bottom-4 z-30 mx-auto flex max-w-2xl flex-wrap items-center gap-2 rounded-xl border border-line-strong bg-raised p-2 ps-4 shadow-lg lg:start-[17.5rem]"
        >
          <span className="font-medium" role="status">
            {t("unsaved", { count: changes.length })}
          </span>
          <div className="min-w-40 grow">
            <Input
              value={message}
              onValueChange={setMessage}
              maxLength={300}
              placeholder={t("message")}
              aria-label={t("message")}
              className="h-8"
            />
          </div>
          <Button size="sm" look="ghost" onClick={() => setDrafts({})}>
            {t("discard")}
          </Button>
          <Button size="sm" look="primary" busy={write.isPending || remove.isPending} onClick={save}>
            {common("save")}
          </Button>
        </section>
      )}
      {details && <SecretDetails row={details} onClose={() => setDetails(undefined)} />}
    </div>
  );
}
