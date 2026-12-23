"use client";
import { type Answer, contract, type PlanName, planNames, plans, sizes } from "@hirz/contracts";
import { Check, CreditCard } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Bars } from "@/components/ui/bars";
import { Button, buttonStyle } from "@/components/ui/button";
import { DialogActions, Drawer } from "@/components/ui/dialog";
import { Badge, Card, Notice, Setting, Skeleton, type Tone } from "@/components/ui/parts";
import { Table } from "@/components/ui/table";
import { say } from "@/components/ui/toast";
import { useApi, useChange, useErrorText, usePages } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useDates, useNumbers } from "@/lib/format";

type Billing = Answer<typeof contract.billing.get>;
type Invoice = Answer<typeof contract.billing.invoices>["items"][number];
type Sold = Exclude<PlanName, "own">;
const tones: Record<Invoice["state"], Tone> = {
  open: "info",
  unknown: "warn",
  failed: "bad",
  paid: "good",
  void: "neutral",
};
/** The plan that was chosen before the page of Stripe, to go on with it after, however often this page is made anew. */
const wanted = {
  keep: (plan: Sold) => sessionStorage.setItem("hirz-plan", plan),
  read: () =>
    typeof sessionStorage === "undefined" ? undefined : ((sessionStorage.getItem("hirz-plan") as Sold) ?? undefined),
  drop: () => sessionStorage.removeItem("hirz-plan"),
};

export function PlanSettings() {
  const t = useTranslations("plan");
  const text = useErrorText();
  const router = useRouter();
  const pathname = usePathname();
  const card = useSearchParams().get("card");
  const [chosen, setChosen] = useState<Sold | undefined>(wanted.read);
  const { data, error } = useApi(
    contract.billing.get,
    {},
    { refetchInterval: (answer) => (answer?.waiting && answer.waiting.state !== "failed" ? 3000 : false) },
  );
  const enter = useChange(contract.billing.card, { onDone: ({ url }) => location.assign(url) });
  const save = useChange(contract.billing.saveCard, { onDone: () => say(t("cardSaved")) });
  const taken = useRef<string>(undefined);
  useEffect(() => {
    if (!card || taken.current === card) return;
    taken.current = card;
    save.mutate({ body: { session: card } });
    router.replace(`${pathname}?view=plan` as "/", { scroll: false });
  }, [card, save, router, pathname]);

  if (error && !data) return <Notice tone="bad">{text(error)}</Notice>;
  if (!data) return <Skeleton className="h-80 rounded-xl" />;
  return (
    <>
      {data.waiting && <Waiting invoice={data.waiting} onCard={() => enter.mutate({})} busy={enter.isPending} />}
      {data.parent ? <Notice>{t("sub")}</Notice> : <Plans billing={data} onChoose={setChosen} />}
      <Used billing={data} />
      {!data.parent && (
        <>
          <Setting title={t("card")} description={t("cardText")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex items-center gap-2.5">
                <CreditCard className="size-4 text-muted" aria-hidden />
                {data.card
                  ? t.rich("cardIs", {
                      brand: () => <span className="capitalize">{data.card!.brand}</span>,
                      last4: data.card.last4,
                      until: () => (
                        <bdi dir="ltr">
                          {String(data.card!.month).padStart(2, "0")}/{data.card!.year}
                        </bdi>
                      ),
                    })
                  : t("noCard")}
              </span>
              <Button onClick={() => enter.mutate({})} busy={enter.isPending || save.isPending}>
                {data.card ? t("otherCard") : t("toCard")}
              </Button>
            </div>
          </Setting>
          <Invoices />
        </>
      )}
      {chosen && (
        <Choose
          plan={chosen}
          billing={data}
          onClose={() => {
            wanted.drop();
            setChosen(undefined);
          }}
          entering={enter.isPending || save.isPending || !!card}
          onCard={() => {
            wanted.keep(chosen);
            enter.mutate({});
          }}
        />
      )}
    </>
  );
}

/** The same in both languages: Arabic would write the sign and the letters of the currency on both sides. */
const price = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);

function Waiting({ invoice, onCard, busy }: { invoice: Invoice; onCard: () => void; busy: boolean }) {
  const t = useTranslations("plan");
  const { state } = invoice;
  if (state !== "open" && state !== "unknown" && state !== "failed") return null;
  return (
    <Notice
      tone={tones[state]}
      action={
        state === "failed" && (
          <Button size="sm" onClick={onCard} busy={busy}>
            {t("otherCard")}
          </Button>
        )
      }
    >
      {t(`waiting.${state}`, { price: price(invoice.cents) })}
    </Notice>
  );
}

function Plans({ billing, onChoose }: { billing: Billing; onChoose: (plan: Sold) => void }) {
  const t = useTranslations("plan");
  const { day } = useDates();
  const { next, until } = billing;
  const running = billing.waiting && billing.waiting.state !== "failed";
  return (
    <div className="grid gap-3">
      <p className="max-w-prose text-muted">{t("text")}</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {planNames.map((name) => {
          const plan = plans[name];
          const mine = billing.plan === name;
          const size = mine ? billing.size : plan.size;
          const cents = mine ? billing.cents : plan.cents;
          const lines = [
            ...sizes.map((key) => t(key, { count: size[key] ?? -1 })),
            t(`support.${plan.support}`),
            t(`hosting.${plan.hosting}`),
          ];
          return (
            <Card key={name} className={cn("flex flex-col gap-4 p-5", mine && "border-ink")}>
              <div className="grid gap-1">
                <h2 className="flex min-h-5 flex-wrap items-center gap-2 font-semibold">
                  {t(`names.${name}`)}
                  {mine && <Badge tone="brand">{t("current")}</Badge>}
                </h2>
                <p className="text-muted">
                  {cents === null ? t("agreed") : t("month", { price: price(cents) })}
                  {mine && until && <span className="block text-[13px]">{t("until", { date: day(until) })}</span>}
                </p>
              </div>
              <ul className="grid gap-1.5 text-[13px]">
                {lines.map((line) => (
                  <li key={line} className="flex gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
                    {line}
                  </li>
                ))}
              </ul>
              <div className="mt-auto">
                {name === "own"
                  ? !mine &&
                    billing.contact && (
                      <a href={`mailto:${billing.contact}`} className={cn(buttonStyle(), "w-full")}>
                        {t("write")}
                      </a>
                    )
                  : (!mine || next) && (
                      <Button
                        className="w-full"
                        disabled={!!running || next === name}
                        aria-label={
                          mine ? t("keep", { plan: t(`names.${name}`) }) : t("choosePlan", { plan: t(`names.${name}`) })
                        }
                        onClick={() => onChoose(name)}
                      >
                        {mine ? t("keep", { plan: t(`names.${name}`) }) : t("choose")}
                      </Button>
                    )}
              </div>
            </Card>
          );
        })}
      </div>
      {next && until && <Notice>{t("then", { date: day(until), plan: t(`names.${next}`) })}</Notice>}
    </div>
  );
}

function Choose({
  plan,
  billing,
  entering,
  onCard,
  onClose,
}: {
  plan: Sold;
  billing: Billing;
  entering: boolean;
  onCard: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("plan");
  const { day } = useDates();
  const { cents } = plans[plan];
  const choose = useChange(contract.billing.choose, {
    onDone: () => {
      say(bigger ? t("paying") : t("changed"));
      onClose();
    },
  });
  const bigger = plan !== billing.plan && cents > (billing.cents ?? 0);
  const card = bigger && !billing.card;
  const name = t(`names.${plan}`);
  return (
    <Drawer
      open
      onClose={onClose}
      title={plan === billing.plan ? t("keep", { plan: name }) : t("choosePlan", { plan: name })}
      description={
        bigger
          ? t("bigger", { price: price(cents) })
          : plan === billing.plan || !billing.until
            ? undefined
            : t("smaller", { date: day(billing.until) })
      }
    >
      {card && <p className="text-muted">{t("needCard")}</p>}
      <DialogActions onCancel={onClose}>
        {card ? (
          <Button look="primary" onClick={onCard} busy={entering}>
            {t("toCard")}
          </Button>
        ) : (
          <Button look="primary" onClick={() => choose.mutate({ body: { plan } })} busy={choose.isPending}>
            {plan === billing.plan ? t("keep", { plan: name }) : t("choosePlan", { plan: name })}
          </Button>
        )}
      </DialogActions>
    </Drawer>
  );
}

function Used({ billing }: { billing: Billing }) {
  const t = useTranslations("plan");
  const { count } = useNumbers();
  const format = useFormatter();
  const dayName = (day: string) =>
    format.dateTime(new Date(`${day}T00:00:00Z`), {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      numberingSystem: "latn",
    });
  const { size, used, days } = billing;
  return (
    <>
      <Setting title={t("used")} description={t("usedText")}>
        <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {sizes.map((key) => (
            <Meter
              key={key}
              name={t(`sizes.${key}`)}
              used={used[key]}
              max={size[key]}
              says={size[key] === null ? count(used[key]) : t("of", { used: count(used[key]), max: count(size[key]!) })}
            />
          ))}
        </dl>
      </Setting>
      {days.length > 0 && (
        <Setting title={t("daily")} description={t("dailyText")}>
          <Bars
            label={t("daily")}
            unit={(count) => t("requestCount", { count })}
            items={days.map(({ day, requests }) => ({ key: day, title: dayName(day), value: requests }))}
          />
        </Setting>
      )}
    </>
  );
}

const Meter = ({ name, used, max, says }: { name: string; used: number; max: number | null; says: string }) => {
  const part = max === null ? 0 : max ? Math.min(1, used / max) : 1;
  return (
    <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5">
      <dt className="font-medium">{name}</dt>
      <dd className="text-muted tabular-nums">{says}</dd>
      {max !== null && (
        <dd aria-hidden className="col-span-2 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div
            className={cn("h-full rounded-full", part >= 1 ? "bg-bad" : part >= 0.8 ? "bg-warn" : "bg-brand")}
            style={{ width: `${Math.max(part * 100, used ? 1 : 0)}%` }}
          />
        </dd>
      )}
    </div>
  );
};

function Invoices() {
  const t = useTranslations("plan");
  const common = useTranslations("common");
  const text = useErrorText();
  const { day } = useDates();
  const { rows, error, retry, ...list } = usePages(contract.billing.invoices);
  if (!rows.length && !error) return null;
  return (
    <section className="grid gap-3">
      <h2 className="font-semibold">{t("invoices")}</h2>
      <Table<Invoice>
        label={t("invoices")}
        rows={rows}
        rowKey={(row) => row.id}
        {...list}
        error={error && !rows.length ? text(error) : undefined}
        onRetry={retry}
        empty={t("noInvoices")}
        columns={[
          {
            key: "number",
            title: t("number"),
            className: "w-full",
            cell: (row) => (
              <div className="grid gap-0.5">
                <span className="font-medium">{t(`kinds.${row.kind}`, { plan: t(`names.${row.plan}`) })}</span>
                <span className="text-[13px] text-muted">
                  <bdi dir="ltr">{row.number}</bdi>, {day(row.createdAt)}
                </span>
              </div>
            ),
          },
          {
            key: "state",
            title: common("status"),
            cell: (row) => <Badge tone={tones[row.state]}>{t(`states.${row.state}`)}</Badge>,
          },
          { key: "sum", title: t("sum"), end: true, cell: (row) => <bdi>{price(row.cents)}</bdi> },
          {
            key: "receipt",
            title: <span className="sr-only">{t("receipt")}</span>,
            end: true,
            cell: (row) =>
              row.receipt && (
                <a
                  href={row.receipt}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={t("receiptFor", { number: row.number })}
                  className="underline underline-offset-4"
                >
                  {t("receipt")}
                </a>
              ),
          },
        ]}
      />
    </section>
  );
}
