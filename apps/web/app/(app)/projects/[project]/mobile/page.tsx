"use client";
import { contract } from "@hirz/contracts";
import { FileKey2, KeyRound, Smartphone } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense, useState } from "react";
import { AddSigningFiles } from "@/components/mobile/add";
import { AppCard } from "@/components/mobile/app";
import { FromApple } from "@/components/mobile/apple";
import { BuildCommands } from "@/components/mobile/build";
import { NewKeystore } from "@/components/mobile/keystore";
import { Button } from "@/components/ui/button";
import { Empty, Page, Skeleton } from "@/components/ui/parts";
import { Tabs } from "@/components/ui/tabs";
import { useApi, useErrorText } from "@/lib/api";
import { useProject } from "@/lib/project";

type Open = { what: "add" | "apple" | "new" | "build"; path: string };

function Mobile() {
  const t = useTranslations("mobile");
  const common = useTranslations("common");
  const secrets = useTranslations("secrets");
  const text = useErrorText();
  const project = useProject();
  // A notice about a certificate that ends leads to its environment.
  const wanted = useSearchParams().get("environment");
  const [chosen, setChosen] = useState(wanted);
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const environment = project.environments.find(({ slug }) => slug === chosen) ?? project.environments[0];
  const { data, error, refetch } = useApi(
    contract.mobile.show,
    { project: project.slug, query: { environment: environment?.slug ?? "" } },
    { enabled: !!environment },
  );
  const mayWrite = project.can("secrets.write");
  const add = mayWrite && (
    <Button look="primary" icon={<FileKey2 className="size-4" />} onClick={() => setOpen({ what: "add", path: "/" })}>
      {t("add.button")}
    </Button>
  );
  const make = mayWrite && (
    <Button icon={<KeyRound className="size-4" />} onClick={() => setOpen({ what: "new", path: "/" })}>
      {t("new.button")}
    </Button>
  );
  const chosenApp = data?.apps.find(({ path }) => path === open?.path);
  const window = environment && open && { environment: environment.slug, path: open.path, onClose: close };
  return (
    <Page
      title={t("title")}
      description={t("text")}
      actions={
        !!data?.apps.length && (
          <>
            {make}
            {add}
          </>
        )
      }
    >
      <Tabs
        label={secrets("environments")}
        value={environment?.slug ?? ""}
        onChange={setChosen}
        tabs={project.environments.map(({ slug, name }) => ({ value: slug, title: name }))}
      />
      {error && !data ? (
        <Empty title={text(error)} action={<Button onClick={() => refetch()}>{common("tryAgain")}</Button>} />
      ) : !data ? (
        <Skeleton className="h-72 rounded-xl" />
      ) : data.apps.length ? (
        data.apps.map((app) => (
          <AppCard
            key={app.path}
            app={app}
            environment={environment!.slug}
            onAdd={() => setOpen({ what: "add", path: app.path })}
            onApple={() => setOpen({ what: "apple", path: app.path })}
            onBuild={() => setOpen({ what: "build", path: app.path })}
          />
        ))
      ) : (
        <Empty
          icon={<Smartphone />}
          title={t("emptyTitle", { environment: environment!.name })}
          action={
            <>
              {add}
              {make}
            </>
          }
        >
          {t("emptyText")}
        </Empty>
      )}
      {window && open.what === "add" && <AddSigningFiles {...window} />}
      {window && open.what === "new" && <NewKeystore {...window} />}
      {window && open.what === "apple" && <FromApple {...window} app={chosenApp} />}
      {window && open.what === "build" && <BuildCommands {...window} app={chosenApp} />}
    </Page>
  );
}
export default function MobilePage() {
  return (
    <Suspense>
      <Mobile />
    </Suspense>
  );
}
