"use client";
import { contract } from "@hirz/contracts";
import { BadgeCheck, Globe, Plus, Radar } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { Authorities } from "@/components/certificates/authorities";
import { NewCertificate } from "@/components/certificates/form";
import { Inventory } from "@/components/certificates/inventory";
import { Programs } from "@/components/certificates/programs";
import { Searches } from "@/components/certificates/searches";
import { ServiceAuthority } from "@/components/certificates/service-form";
import { Start } from "@/components/certificates/start";
import { Button } from "@/components/ui/button";
import { Empty, Page, Skeleton } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";
import { useView } from "@/lib/use-view";

export default function CertificatesPage() {
  return (
    <Suspense>
      <Certificates />
    </Suspense>
  );
}

function Certificates() {
  const t = useTranslations("certificates");
  const text = useErrorText();
  const project = useProject();
  const place = { project: project.slug };
  const [view, setView] = useView<"certificates" | "searches" | "programs" | "authorities">("certificates");
  const [open, setOpen] = useState<"start" | "service" | "new">();
  // A notice leads to one certificate.
  const asked = useSearchParams().get("certificate") ?? undefined;
  const [shown, setShown] = useState(asked);
  const [last, setLast] = useState(asked);
  if (asked !== last) {
    setLast(asked);
    if (asked) setShown(asked);
  }
  const close = () => setOpen(undefined);
  const { data, error } = useApi(contract.authorities.list, place);
  const profiles = useApi(contract.certificateProfiles.list, place);
  const { data: any } = useApi(contract.certificates.list, { ...place, query: { limit: 1 } });
  if (error && !data) return <Empty title={text(error)} />;
  if (!data || !profiles.data || !any) return <Skeleton className="h-64 rounded-xl" />;
  const manage = project.can("certificates.manage");
  const issue = project.can("certificates.issue") && profiles.data.items.length > 0;
  const nothing = !data.items.length && !any.items.length && view !== "searches";
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        issue && (
          <Button look="primary" icon={<Plus className="size-4" />} onClick={() => setOpen("new")}>
            {t("new")}
          </Button>
        )
      }
    >
      {nothing ? (
        <Empty
          icon={<BadgeCheck />}
          title={t("empty")}
          action={
            manage && (
              <div className="flex flex-wrap justify-center gap-2">
                <Button look="primary" onClick={() => setOpen("start")}>
                  {t("start")}
                </Button>
                <Button icon={<Globe className="size-4" />} onClick={() => setOpen("service")}>
                  {t("services.add")}
                </Button>
                <Button icon={<Radar className="size-4" />} onClick={() => setView("searches")}>
                  {t("searches.add")}
                </Button>
              </div>
            )
          }
        >
          {t(manage ? "emptyText" : "emptyForOthers")}
        </Empty>
      ) : (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={[
            { value: "certificates", title: t("title") },
            { value: "searches", title: t("searches.title") },
            ...(data.items.length > 0 ? [{ value: "programs" as const, title: t("programs.title") }] : []),
            { value: "authorities", title: t("authorities") },
          ]}
        >
          {view === "certificates" ? (
            <Inventory shown={shown} onShow={setShown} />
          ) : view === "searches" ? (
            <Searches onFound={() => setView("certificates")} />
          ) : view === "programs" ? (
            <Programs profiles={profiles.data.items} />
          ) : (
            <Authorities
              authorities={data.items}
              profiles={profiles.data.items}
              onStart={() => setOpen("start")}
              onConnect={() => setOpen("service")}
            />
          )}
        </Tabs>
      )}
      {open === "start" && <Start onClose={close} />}
      {open === "service" && <ServiceAuthority onClose={close} />}
      {open === "new" && (
        <NewCertificate
          profiles={profiles.data.items}
          onClose={close}
          onMade={(id) => {
            close();
            setView("certificates");
            setShown(id);
          }}
        />
      )}
    </Page>
  );
}
