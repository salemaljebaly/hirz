"use client";
import { contract } from "@hirz/contracts";
import { useTranslations } from "next-intl";
import { GeneralSettings } from "@/components/settings/general";
import { PlanSettings } from "@/components/settings/plan";
import { ProgramSettings } from "@/components/settings/programs";
import { SignInSettings } from "@/components/settings/sign-in";
import { TemplateSettings } from "@/components/settings/templates";
import { Page } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useAdvanced } from "@/lib/advanced";
import { useApi } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useView } from "@/lib/use-view";

const views = {
  general: GeneralSettings,
  signIn: SignInSettings,
  templates: TemplateSettings,
  programs: ProgramSettings,
  plan: PlanSettings,
};
type View = keyof typeof views;

export default function SettingsPage() {
  const t = useTranslations("settings");
  const { can, plans } = useSession();
  const [advanced] = useAdvanced();
  const [view, setView] = useView<View>("general");
  const mayPrograms = can("agents.manage");
  const mayTemplates = can("templates.read");
  const { data: programs } = useApi(contract.oauthApps.list, {}, { enabled: mayPrograms });
  const { data: templates } = useApi(contract.templates.list, {}, { enabled: mayTemplates });
  const shown: Record<View, boolean> = {
    general: true,
    plan: plans && can("billing.manage"),
    signIn: can("sign-in.manage"),
    templates: mayTemplates && (advanced || !!templates?.items.length),
    programs: mayPrograms && (advanced || !!programs?.items.length),
  };
  const tabs = (Object.keys(views) as View[]).filter((key) => shown[key]);
  const Shown = views[shown[view] ? view : "general"];
  return (
    <Page title={t("title")}>
      {tabs.length > 1 && (
        <Tabs
          label={t("title")}
          value={view}
          onChange={setView}
          tabs={tabs.map((value) => ({ value, title: t(`tabs.${value}`) }))}
        />
      )}
      <Shown />
    </Page>
  );
}
