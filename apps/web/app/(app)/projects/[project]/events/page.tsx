"use client";
import { useTranslations } from "next-intl";
import { EventList } from "@/components/events/list";
import { Webhooks } from "@/components/events/webhooks";
import { Page } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useProject } from "@/lib/project";
import { useView } from "@/lib/use-view";

export default function EventsPage() {
  const t = useTranslations("happened");
  const project = useProject();
  const [view, setView] = useView<"events" | "webhooks">("events");
  const manage = project.can("webhooks.manage");
  return (
    <Page title={t("title")} description={t("text")}>
      {manage && (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={(["events", "webhooks"] as const).map((value) => ({ value, title: t(`tabs.${value}`) }))}
        />
      )}
      {manage && view === "webhooks" ? <Webhooks /> : <EventList />}
    </Page>
  );
}
