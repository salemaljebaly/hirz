"use client";
import {
  AppWindow,
  Bot,
  Check,
  FileText,
  KeyRound,
  type LucideIcon,
  MessageCircle,
  RotateCw,
  StickyNote,
  Timer,
  UsersRound,
  Worm,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { CSSProperties, ReactNode } from "react";
import { Letters } from "@/components/ui/gallery";
import { Mark } from "@/components/ui/mark";
import { Badge } from "@/components/ui/parts";
import { cn } from "@/lib/cn";

/** When something begins to move, in milliseconds. */
const at = (ms: number) => ({ "--at": `${ms}ms` }) as CSSProperties;

/** Names and values read left to right, also in Arabic. */
const Mono = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span dir="ltr" className={cn("font-mono text-[12px]", className)}>
    {children}
  </span>
);
const Hidden = () => <Mono className="text-faint">••••••</Mono>;

const Chip = ({ icon: Icon, children, wait }: { icon: LucideIcon; children: ReactNode; wait: number }) => (
  <span
    style={at(wait)}
    className="arrive flex items-center gap-1.5 rounded-lg border border-line bg-raised px-2 py-1.5 sm:gap-2 sm:px-2.5 text-[13px] whitespace-nowrap [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted"
  >
    <Icon />
    {children}
  </span>
);
/** A line that grows from the start to the end, and what goes along it. */
const Track = ({ wait, children }: { wait: number; children?: ReactNode }) => (
  <span className="relative h-px min-w-2 grow">
    <span style={at(wait)} className="stretch absolute inset-0 bg-line-strong" />
    {children}
  </span>
);
const Tile = ({ children, wait, className }: { children: ReactNode; wait: number; className?: string }) => (
  <span
    style={at(wait)}
    className={cn(
      "arrive grid size-12 shrink-0 place-items-center rounded-xl border border-line bg-raised [&_svg]:size-5",
      className,
    )}
  >
    {children}
  </span>
);

function Welcome() {
  const t = useTranslations("tour.scene");
  return (
    <div className="flex w-full items-center gap-1.5 sm:gap-2">
      <div className="grid gap-2">
        <Chip icon={FileText} wait={0}>
          <Mono>.env</Mono>
        </Chip>
        <Chip icon={MessageCircle} wait={120}>
          {t("chat")}
        </Chip>
        <Chip icon={StickyNote} wait={240}>
          {t("note")}
        </Chip>
      </div>
      <Track wait={500} />
      <Tile wait={700} className="size-16 border-line-strong [&_svg]:size-9">
        <Mark />
      </Tile>
      <Track wait={1000} />
      <div className="grid gap-2">
        <Chip icon={AppWindow} wait={1300}>
          {t("app")}
        </Chip>
        <Chip icon={UsersRound} wait={1420}>
          {t("team")}
        </Chip>
        <Chip icon={Bot} wait={1540}>
          {t("agent")}
        </Chip>
      </div>
    </div>
  );
}

function Secrets() {
  const t = useTranslations("tour.scene");
  const row = "grid grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] items-center gap-2 px-3";
  return (
    <div className="w-full overflow-hidden rounded-lg border border-line bg-raised">
      <div className={cn(row, "h-8 border-line border-b bg-sunken")}>
        <span />
        {["dev", "staging", "prod"].map((name) => (
          <Mono key={name} className="text-muted">
            {name}
          </Mono>
        ))}
      </div>
      {["API_URL", "PAYMENT_KEY", "SMTP_URL", "MAPS_KEY"].map((name, i) => (
        <div key={name} style={at(150 + i * 150)} className={cn(row, "arrive h-9 border-line not-last:border-b")}>
          <Mono className="truncate">{name}</Mono>
          <Hidden />
          <Hidden />
          {name === "SMTP_URL" ? (
            <span style={at(1000)} className="arrive">
              <Badge tone="warn">{t("missing")}</Badge>
            </span>
          ) : (
            <Hidden />
          )}
        </div>
      ))}
    </div>
  );
}

function Run() {
  const t = useTranslations("tour.scene");
  return (
    <div className="grid w-full gap-3">
      <div className="flex flex-wrap justify-center gap-2">
        {["DATABASE_URL", "PAYMENT_KEY", "MAPS_KEY"].map((name, i) => (
          <span
            key={name}
            style={at(1100 + i * 140)}
            className="arrive flex items-center gap-1.5 rounded-md bg-brand-soft px-2 py-1 text-brand [&_svg]:size-3.5"
          >
            <KeyRound />
            <Mono>{name}</Mono>
          </span>
        ))}
      </div>
      <div dir="ltr" className="grid gap-2 rounded-lg bg-[#171715] p-4 font-mono text-[13px] text-[#f1f1ee]">
        <span className="flex gap-2">
          <span className="text-[#a5a59d]">$</span>
          <span style={at(200)} className="typed">
            <span className="text-[#ff8a4c]">hirz run --</span> npm start
          </span>
        </span>
        <span style={at(1700)} className="arrive flex items-center gap-2 text-[#5fd08f]">
          <Check className="size-4" />
          <span dir="auto" className="font-sans">
            {t("ready")}
          </span>
        </span>
      </div>
    </div>
  );
}

function Syncs() {
  return (
    <div className="flex w-full items-center">
      <span className="arrive flex shrink-0 items-center gap-2 rounded-lg border border-line-strong bg-raised px-3 py-2.5 [&_svg]:size-4 [&_svg]:text-brand">
        <KeyRound />
        <Mono>API_KEY</Mono>
      </span>
      <Track wait={300} />
      <div className="grid gap-2 border-line-strong border-s ps-4">
        {["GitHub", "AWS", "Vercel"].map((name, i) => (
          <span
            key={name}
            style={at(700 + i * 160)}
            className="arrive flex items-center gap-2 rounded-lg border border-line bg-raised p-1.5 pe-3"
          >
            <Letters of={name} className="size-7" />
            <span dir="ltr" className="grow text-[13px]">
              {name}
            </span>
            <span style={at(1200 + i * 200)} className="arrive text-good">
              <Check className="size-4" />
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function Changes() {
  const t = useTranslations("tour.scene");
  const card = "arrive grid justify-items-center gap-3 rounded-xl border border-line bg-raised px-3 py-5 text-center";
  return (
    <div className="grid w-full grid-cols-2 gap-3">
      <div className={card}>
        <span style={at(500)} className="turn text-brand">
          <RotateCw className="size-8" />
        </span>
        <span className="grid gap-1">
          <Mono className="text-faint line-through">••••••••</Mono>
          <span style={at(1200)} className="arrive">
            <Mono>••••••••</Mono>
          </span>
        </span>
        <span style={at(1200)} className="arrive">
          <Badge tone="good">{t("changed")}</Badge>
        </span>
      </div>
      <div style={at(150)} className={card}>
        <span className="relative grid size-14 place-items-center text-brand">
          <svg aria-hidden viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" fill="none" strokeWidth="3">
            <circle cx="18" cy="18" r="16" className="stroke-line" />
            <circle
              {...{ cx: 18, cy: 18, r: 16, pathLength: 100, strokeDasharray: 100, strokeDashoffset: 78 }}
              strokeLinecap="round"
              style={at(500)}
              className="drain stroke-current"
            />
          </svg>
          <Timer className="size-6" />
        </span>
        <Mono>1:00:00</Mono>
        <span style={at(1200)} className="arrive">
          <Badge>{t("ends")}</Badge>
        </span>
      </div>
    </div>
  );
}

function Agents() {
  const t = useTranslations("tour.scene");
  return (
    <div className="grid w-full gap-4">
      <div className="flex items-center">
        <Tile wait={0}>
          <Bot />
        </Tile>
        <Track wait={300}>
          <span
            style={at(600)}
            className="travel absolute start-[calc(100%-1rem)] top-[-3px] size-1.5 rounded-full bg-muted"
          />
        </Track>
        <Tile wait={150} className="size-14 border-line-strong [&_svg]:size-8">
          <Mark />
        </Tile>
        <Track wait={1200}>
          <span
            style={at(1500)}
            className="travel absolute start-[calc(100%-2rem)] top-[-11px] rounded-md bg-brand-soft p-1 text-brand"
          >
            <KeyRound className="size-3.5" />
          </span>
        </Track>
        <Tile wait={300}>
          <AppWindow />
        </Tile>
      </div>
      <div className="flex justify-between text-[12px] text-muted">
        <span className="grid gap-1.5">
          {t("agent")}
          <span style={at(900)} className="arrive">
            <Badge tone="good">{t("noKey")}</Badge>
          </span>
        </span>
        <span>{t("service")}</span>
      </div>
    </div>
  );
}

function Together() {
  const t = useTranslations("tour.scene");
  return (
    <div className="grid w-full gap-3">
      <div className="arrive flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-strong bg-raised px-3.5 py-3">
        <span className="grid gap-0.5">
          <span className="font-medium">{t("change")}</span>
          <Mono className="text-muted">prod</Mono>
        </span>
        <span className="grid justify-items-end *:col-start-1 *:row-start-1">
          <Badge tone="warn">{t("waits")}</Badge>
          <span style={at(1000)} className="arrive flex w-full justify-end bg-raised">
            <Badge tone="good">
              <Check className="size-3" />
              {t("approved")}
            </Badge>
          </span>
        </span>
      </div>
      <ul className="grid gap-2 ps-3">
        {(["log1", "log2"] as const).map((line, i) => (
          <li key={line} style={at(500 + i * 800)} className="arrive flex items-center gap-2.5 text-[13px]">
            <span className={cn("size-1.5 rounded-full", i ? "bg-good" : "bg-warn")} />
            <span className="grow">{t(line)}</span>
            <Mono className="text-faint">{i ? "09:44" : "09:41"}</Mono>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Watch() {
  const t = useTranslations("tour.scene");
  return (
    <div className="grid w-full gap-3">
      <div className="relative overflow-hidden rounded-lg border border-line bg-raised py-2">
        <span style={at(200)} className="scan absolute inset-x-0 h-0.5 bg-brand" />
        {["port: 8080", "payment_key: live_••••••", "region: eu-west-1"].map((line, i) => (
          <div key={line} className="relative flex h-8 items-center justify-between px-3">
            {i === 1 && <span style={at(900)} className="arrive absolute inset-0 bg-bad-soft" />}
            <Mono className="relative">{line}</Mono>
            {i === 1 && (
              <span style={at(1000)} className="arrive relative font-medium text-[12px] text-bad">
                {t("leaked")}
              </span>
            )}
          </div>
        ))}
      </div>
      <span
        style={at(1700)}
        className="arrive flex items-center gap-2.5 justify-self-center rounded-lg border border-line bg-raised px-3 py-2 text-[13px]"
      >
        <Worm className="size-4 text-brand" />
        {t("decoy")}
      </span>
    </div>
  );
}

export const scenes = {
  welcome: Welcome,
  secrets: Secrets,
  run: Run,
  syncs: Syncs,
  changes: Changes,
  agents: Agents,
  together: Together,
  watch: Watch,
};

/** A small picture that shows what the words say. It adds nothing for somebody who hears the page. */
export function Scene({ of }: { of: keyof typeof scenes }) {
  const Picture = scenes[of];
  return (
    <div
      aria-hidden
      data-scene
      className="grid h-60 place-items-center overflow-hidden rounded-xl border border-line bg-[radial-gradient(var(--line)_1px,transparent_1px)] bg-[length:16px_16px] bg-sunken px-5 sm:px-8"
    >
      <Picture />
    </div>
  );
}
