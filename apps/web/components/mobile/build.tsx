"use client";
import type { MobileApp } from "@hirz/contracts";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { CopyBlock } from "@/components/ui/copy";
import { Drawer } from "@/components/ui/dialog";
import { Code } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useProject } from "@/lib/project";

const tools = {
  flutter: { android: ["flutter run", "flutter build appbundle"], ios: ["flutter build ipa"] },
  gradle: { android: ["./gradlew bundleRelease"], ios: [] },
  xcode: { android: [], ios: ["xcodebuild -workspace App.xcworkspace -scheme App archive"] },
  fastlane: { android: ["bundle exec fastlane android beta"], ios: ["bundle exec fastlane ios beta"] },
} as const;
type Tool = keyof typeof tools;

/** From here to a signed app: link the folder once, then put `hirz mobile run --` in front of the build. */
export function BuildCommands({
  app,
  environment,
  path,
  onClose,
}: {
  app: MobileApp | undefined;
  environment: string;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations("mobile.build");
  const project = useProject();
  const sides = { android: !app || !!app.android, ios: !app || !!app.ios };
  const commands = (tool: Tool) =>
    (["android", "ios"] as const).flatMap((side) => (sides[side] ? [...tools[tool][side]] : []));
  const possible = (Object.keys(tools) as Tool[]).filter((tool) => commands(tool).length);
  const [tool, setTool] = useState<Tool>(possible[0] ?? "flutter");
  return (
    <Drawer
      open
      wide
      onClose={onClose}
      title={t("title")}
      description={t.rich("text", { command: () => <Code>hirz mobile run --</Code> })}
    >
      <div className="grid gap-6">
        <section className="grid gap-1.5">
          <h3 className="font-medium">{t("link")}</h3>
          <p className="text-muted">{t(sides.android ? "linkAndroid" : "linkText")}</p>
          <CopyBlock
            value={[
              `hirz link ${project.slug} --environment ${environment}${path === "/" ? "" : ` --path ${path}`}`,
              ...(sides.android ? ["hirz mobile setup"] : []),
            ].join("\n")}
          />
        </section>
        <section className="grid gap-3">
          <h3 className="font-medium">{t("run")}</h3>
          <Tabs
            label={t("run")}
            value={tool}
            onChange={setTool}
            tabs={possible.map((value) => ({ value, title: t(`tools.${value}`) }))}
          />
          <CopyBlock
            value={commands(tool)
              .map((one) => `hirz mobile run -- ${one}`)
              .join("\n")}
          />
          <p className="text-muted">{t("after")}</p>
          {sides.ios && <p className="text-muted">{t("mac")}</p>}
        </section>
        <Link href="/docs/mobile" className="justify-self-start font-medium underline underline-offset-2">
          {t("docs")}
        </Link>
      </div>
    </Drawer>
  );
}
