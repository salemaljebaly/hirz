"use client";
import type { MobileApp } from "@hirz/contracts";
import { FileKey2, RefreshCw, Terminal } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Copy } from "@/components/ui/copy";
import { Badge, Code, Notice, Setting } from "@/components/ui/parts";
import { useDates } from "@/lib/format";
import { useProject } from "@/lib/project";

type Android = NonNullable<MobileApp["android"]>;
type Ios = NonNullable<MobileApp["ios"]>;
const month = 30 * 24 * 3600_000;

/** What signs one app: whose name is on it, until when, and what a build would trip over. */
export function AppCard({
  app: { path, android, ios },
  environment,
  onAdd,
  onApple,
  onBuild,
}: {
  app: MobileApp;
  environment: string;
  onAdd: () => void;
  onApple: () => void;
  onBuild: () => void;
}) {
  const t = useTranslations("mobile");
  const project = useProject();
  const secrets = new URLSearchParams({ environment, ...(path !== "/" && { path }) });
  return (
    <Setting
      title={path === "/" ? project.name : <bdi dir="ltr">{path.slice(1)}</bdi>}
      footer={
        <>
          <Link
            href={`/projects/${project.slug}?${secrets}`}
            className="me-auto text-[13px] text-muted underline-offset-4 hover:underline"
          >
            {t("seeSecrets")}
          </Link>
          {project.can("secrets.write") && (
            <Button size="sm" icon={<FileKey2 className="size-4" />} onClick={onAdd}>
              {t("change")}
            </Button>
          )}
          {ios?.store && project.can("secrets.write") && (
            <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={onApple}>
              {t("apple.button")}
            </Button>
          )}
          <Button size="sm" icon={<Terminal className="size-4" />} onClick={onBuild}>
            {t("build.button")}
          </Button>
        </>
      }
    >
      <div className="grid items-start gap-x-10 gap-y-6 lg:grid-cols-2">
        {android && <AndroidSide of={android} />}
        {ios && <IosSide of={ios} />}
      </div>
    </Setting>
  );
}

const Side = ({ title, problems, children }: { title: string; problems: Android["problems"]; children: ReactNode }) => (
  <section className="grid gap-3">
    <h3 className="font-medium">{title}</h3>
    <Problems of={problems} />
    <dl className="grid grid-cols-[minmax(0,1fr)] gap-3">{children}</dl>
  </section>
);

function Problems({ of: problems }: { of: Android["problems"] }) {
  const t = useTranslations("mobile.problems");
  if (!problems.length) return null;
  return (
    <Notice tone={problems.every(({ code }) => code === "ends-soon") ? "warn" : "bad"}>
      <ul className="grid gap-1">
        {problems.map(({ code, secret }) => (
          <li key={secret + code}>{t.rich(code, { secret: () => <Code>{secret}</Code> })}</li>
        ))}
      </ul>
    </Notice>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="grid gap-0.5">
    <dt className="text-[13px] text-muted">{name}</dt>
    <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{children}</dd>
  </div>
);

function Until({ when }: { when: string }) {
  const t = useTranslations("mobile");
  const { day, ago } = useDates();
  const left = Date.parse(when) - Date.now();
  return (
    <>
      <time dateTime={when}>{day(when)}</time>
      {left < month && <Badge tone={left < 0 ? "bad" : "warn"}>{left < 0 ? t("ended") : ago(when)}</Badge>}
    </>
  );
}

/** Google and Apple ask for them when an app signs people in, or opens links. */
function Fingerprint({ name, value }: { name: string; value: string }) {
  const t = useTranslations("common");
  return (
    <Fact name={name}>
      <span className="flex min-w-0 max-w-full items-center gap-1">
        <Code className="truncate">{value}</Code>
        <Copy value={value} label={t("copyOne", { name })} />
      </span>
    </Fact>
  );
}

function AndroidSide({ of: { key, play, problems, file } }: { of: Android }) {
  const t = useTranslations("mobile");
  return (
    <Side title="Android" problems={problems}>
      {key ? (
        <>
          <Fact name={t("signedBy")}>
            <bdi>{key.owner}</bdi>
            <Code className="text-muted">{key.alias}</Code>
          </Fact>
          <Fact name={t("until")}>
            <Until when={key.until} />
          </Fact>
          <Fingerprint name="SHA-1" value={key.sha1} />
          <Fingerprint name="SHA-256" value={key.sha256} />
        </>
      ) : (
        file && (
          <Fact name={t("keystore")}>
            <Code>{file.name}</Code>
          </Fact>
        )
      )}
      {play && (
        <Fact name="Google Play">
          <Code className="break-all">{play.account ?? play.file.name}</Code>
        </Fact>
      )}
    </Side>
  );
}

function IosSide({ of: { certificate, profiles, store, problems, file } }: { of: Ios }) {
  const t = useTranslations("mobile");
  return (
    <Side title="iOS" problems={problems}>
      {certificate ? (
        <>
          <Fact name={t("signedBy")}>
            <bdi>{certificate.owner}</bdi>
          </Fact>
          <Fact name={t("until")}>
            <Until when={certificate.until} />
          </Fact>
        </>
      ) : (
        file && (
          <Fact name={t("certificate")}>
            <Code>{file.name}</Code>
          </Fact>
        )
      )}
      {profiles.length > 0 && (
        <Fact name={t("profiles")}>
          <ul className="grid w-full gap-2">
            {profiles.map(({ secret, file: { name }, profile }) => (
              <li key={secret} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Code className="break-all">{profile?.app ?? name}</Code>
                {profile && (
                  <>
                    <Badge>{t(`profileKinds.${profile.kind}`)}</Badge>
                    <span className="flex items-center gap-2 text-[13px] text-muted">
                      <Until when={profile.until} />
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Fact>
      )}
      {store && (
        <Fact name="App Store Connect">
          <Code>{store.keyId ?? store.file.name}</Code>
        </Fact>
      )}
    </Side>
  );
}
