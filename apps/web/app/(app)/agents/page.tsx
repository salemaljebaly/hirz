"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { Asks } from "@/components/agent-work/asks";
import { Proxies } from "@/components/agent-work/proxies";
import { Sessions } from "@/components/agent-work/sessions";
import { Connected } from "@/components/agents/connected";
import { Badge, Page } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useView } from "@/lib/use-view";

const views = ["running", "asks", "connected", "proxies"] as const;

export default function AgentsPage() {
  const t = useTranslations("agentWork");
  const { can } = useSession();
  const [view, setView] = useView<(typeof views)[number]>("running");
  const { data } = useApi(contract.agentAsks.list, { query: { state: "open" } }, { refetchInterval: 5000 });
  const waiting = data?.items.filter(({ mayDecide }) => mayDecide).length ?? 0;
  const shown = views.filter((one) => one !== "proxies" || can("agents.manage"));
  return (
    <Page title={t("title")} description={t("pageText")}>
      <Tabs
        label={t("title")}
        value={view}
        onChange={setView}
        tabs={shown.map((value) => ({
          value,
          title: (
            <>
              {t(`views.${value}`)}
              {value === "asks" && waiting > 0 && <Badge tone="brand">{waiting}</Badge>}
            </>
          ),
        }))}
      />
      {view === "running" && <Sessions />}
      {view === "asks" && <Asks />}
      {view === "connected" && <Connected />}
      {view === "proxies" && <Proxies />}
    </Page>
  );
}
