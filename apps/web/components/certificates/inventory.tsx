"use client";
import { contract } from "@hirz/contracts";
import { BadgeCheck, FileUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useDeferredValue, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { SearchBox, Table } from "@/components/ui/table";
import { useErrorText, usePages } from "@/lib/api";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";
import { CertificateDetails } from "./details";
import { BringCertificate } from "./form";
import { type Certificate, StateBadge } from "./parts";

const states = ["good", "ending", "ended", "revoked", "ordering", "failed"] as const;

export function Inventory({ shown, onShow }: { shown: string | undefined; onShow: (id?: string) => void }) {
  const t = useTranslations("certificates");
  const common = useTranslations("common");
  const text = useErrorText();
  const project = useProject();
  const { ago, full } = useDates();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<(typeof states)[number] | "any">("any");
  const [bringing, setBringing] = useState(false);
  const wanted = useDeferredValue(search);
  const { rows, error, retry, ...list } = usePages(contract.certificates.list, {
    project: project.slug,
    query: { ...(wanted && { search: wanted }), ...(state !== "any" && { state }) },
  });
  const narrowed = !!search || state !== "any";
  return (
    <>
      {(rows.length > 0 || narrowed) && (
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox value={search} onChange={setSearch} label={t("search")} className="grow sm:max-w-xs" />
          <Select
            label={t("state")}
            value={state}
            onChange={setState}
            className="w-44"
            options={[
              { value: "any", label: t("anyState") },
              ...states.map((value) => ({ value, label: t(`states.${value}`) })),
            ]}
          />
          {project.can("certificates.issue") && (
            <Button className="ms-auto" icon={<FileUp className="size-4" />} onClick={() => setBringing(true)}>
              {t("bring")}
            </Button>
          )}
        </div>
      )}
      <Table<Certificate>
        label={t("title")}
        rows={rows as Certificate[]}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        onRow={(row) => onShow(row.id)}
        empty={
          <Empty
            icon={<BadgeCheck />}
            title={t(narrowed ? "nothing" : "none")}
            action={
              !narrowed &&
              project.can("certificates.issue") && (
                <Button icon={<FileUp className="size-4" />} onClick={() => setBringing(true)}>
                  {t("bring")}
                </Button>
              )
            }
          >
            {!narrowed && t("noneText")}
          </Empty>
        }
        columns={[
          {
            key: "name",
            title: common("name"),
            className: "w-full",
            cell: (row) => (
              <span className="grid gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-start font-medium break-all underline-offset-4 hover:underline"
                    onClick={() => onShow(row.id)}
                  >
                    <bdi>{row.name}</bdi>
                  </button>
                  <StateBadge of={row} />
                </span>
                {row.names.length > 1 && (
                  <span className="text-[13px] text-muted">{t("moreNames", { count: row.names.length - 1 })}</span>
                )}
              </span>
            ),
          },
          {
            key: "ends",
            title: t("ends"),
            className: "whitespace-nowrap",
            cell: (row) => (
              <span className="grid gap-0.5">
                {row.endsAt && (
                  <time dateTime={row.endsAt} title={full(row.endsAt)}>
                    {ago(row.endsAt)}
                  </time>
                )}
                {row.nextTryAt && <span className="text-[13px] text-muted">{t("renewsItself")}</span>}
              </span>
            ),
          },
          {
            key: "from",
            title: t("from"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => <bdi>{row.authority?.name ?? t("elsewhere")}</bdi>,
          },
          {
            key: "owner",
            title: t("owner"),
            className: "whitespace-nowrap text-muted",
            cell: (row) => <bdi>{row.owner.name}</bdi>,
          },
        ]}
      />
      {shown && <CertificateDetails id={shown} onClose={() => onShow(undefined)} />}
      {bringing && (
        <BringCertificate
          onClose={() => setBringing(false)}
          onMade={(id) => {
            setBringing(false);
            onShow(id);
          }}
        />
      )}
    </>
  );
}
