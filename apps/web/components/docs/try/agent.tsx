"use client";
import { Bot, ShieldCheck, Store } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { Choice } from "./choice";
import { Try } from "./frame";

const requests = {
  read: { line: "GET /v1/orders", answer: '200 { "orders": 3 }' },
  delete: { line: "DELETE /v1/orders/7", answer: "" },
  refund: { line: "POST /v1/refunds", answer: '201 { "refunded": true }' },
} as const;
type Kind = keyof typeof requests;
/** How far it is: asked, looked at by the proxy, arrived at the service, answered. */
type Stage = 0 | 1 | 2 | 3;

function Station({
  icon,
  title,
  about,
  on,
  children,
}: {
  icon: ReactNode;
  title: string;
  about: string;
  on: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className={cn(
        "grid min-w-0 content-start gap-2 rounded-xl border p-3 transition-colors duration-300",
        on ? "border-brand bg-brand-soft" : "border-line bg-page",
      )}
    >
      <p className="flex items-center gap-2 font-semibold [&_svg]:size-4 [&_svg]:text-brand">
        {icon}
        {title}
      </p>
      <p className="text-[13px] text-muted">{about}</p>
      <div className="grid min-h-28 content-start gap-1.5 rounded-lg bg-surface p-2.5 text-[12px]">{children}</div>
    </li>
  );
}
const Line = ({ children }: { children: ReactNode }) => (
  <code dir="ltr" className="block text-start font-mono break-words">
    {children}
  </code>
);

/** One request of an agent on its way: what each side sees, and where the credential is. */
export function AgentStory() {
  const t = useTranslations("docs.agentStory");
  const [kind, setKind] = useState<Kind>();
  const [stage, setStage] = useState<Stage>(0);
  const [said, setSaid] = useState<"yes" | "no">();
  const asks = kind === "refund" && stage === 1 && !said;
  const refused = kind === "delete" || said === "no";
  useEffect(() => {
    if (!kind || asks || stage === 3) return;
    // What is refused never gets as far as the service.
    const timer = setTimeout(() => setStage(stage === 1 && refused ? 3 : ((stage + 1) as Stage)), 1100);
    return () => clearTimeout(timer);
  }, [kind, stage, asks, refused]);
  const begin = (next: Kind) => {
    setKind(next);
    setStage(0);
    setSaid(undefined);
  };
  const { line, answer } = requests[kind ?? "read"];
  const arrived = kind && stage >= 2 && !refused;
  return (
    <Try title={t("title")} about={t("about")}>
      <Choice
        label={t("choose")}
        options={(Object.keys(requests) as Kind[]).map((value) => ({ value, title: t(`requests.${value}`) }))}
        value={kind}
        onChange={begin}
      />
      <ol className="grid gap-3 md:grid-cols-3">
        <Station
          icon={<Bot aria-hidden />}
          title={t("agent")}
          about={t("agentSees")}
          on={!!kind && stage !== 1 && stage !== 2}
        >
          <Line>API_KEY=</Line>
          {kind && <Line>→ {line}</Line>}
          {kind && stage === 3 && <Line>← {refused ? "403" : answer}</Line>}
        </Station>
        <Station
          icon={<ShieldCheck aria-hidden />}
          title={t("proxy")}
          about={t("proxyDoes")}
          on={!!kind && stage === 1}
        >
          {kind && stage >= 1 && (
            <div role="status" className="grid gap-1.5">
              <p className={cn("font-medium", refused ? "text-bad" : asks ? "text-warn" : "text-good")}>
                {t(refused ? (said ? "personNo" : "ruleNo") : asks ? "waits" : said ? "personYes" : "ruleYes")}
              </p>
              {asks && (
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" look="primary" onClick={() => setSaid("yes")}>
                    {t("approve")}
                  </Button>
                  <Button size="sm" onClick={() => setSaid("no")}>
                    {t("refuse")}
                  </Button>
                </div>
              )}
              {!asks && !refused && <p>{t("putsIn")}</p>}
            </div>
          )}
        </Station>
        <Station icon={<Store aria-hidden />} title={t("service")} about={t("serviceGets")} on={!!kind && stage === 2}>
          {arrived && (
            <>
              <Line>{line}</Line>
              <Line>
                Authorization: Bearer <mark className="rounded bg-good-soft px-0.5 text-good">demo-key-7f3a</mark>
              </Line>
            </>
          )}
          {kind && refused && stage === 3 && <p className="text-muted">{t("nothingCame")}</p>}
        </Station>
      </ol>
      <p role="status" className="min-h-6 text-muted">
        {kind && stage === 3 ? t(`end.${refused ? "refused" : "done"}`) : ""}
      </p>
    </Try>
  );
}
