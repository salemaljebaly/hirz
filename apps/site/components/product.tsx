"use client";
import {
  BadgeCheck,
  Bot,
  ChartNoAxesColumn,
  Check,
  Clock,
  CloudUpload,
  Eye,
  EyeOff,
  Inbox,
  KeyRound,
  OctagonX,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { Messages } from "@/lib/messages";
import { Mark } from "./drawings";

type Words = Messages["product"];
const icons = {
  secrets: KeyRound,
  syncs: RefreshCw,
  rotations: RotateCw,
  accounts: SquareTerminal,
  agents: Bot,
  certificates: BadgeCheck,
  requests: Inbox,
  insights: ChartNoAxesColumn,
  audit: ScrollText,
};
type Screen = keyof typeof icons;
const screens = Object.keys(icons) as Screen[];
/** The screens that the cards under the dashboard speak of. */
const reasons = ["secrets", "requests", "accounts", "insights"] as const;

/** Writes what the visitor did into the audit log of the drawing. */
type Log = (what: keyof Words["audit"]["did"], name?: string) => void;

type Row = { name: string; values: (string | null)[] };
const shop: Row[] = [
  { name: "CHECKOUT_V2", values: ["A", "A", null] },
  { name: "DATABASE_URL", values: ["A", "B", "C"] },
  { name: "MAIL_FROM", values: ["A", "A", "A"] },
  { name: "MAPS_KEY", values: ["A", "A", "B"] },
  { name: "PAYMENT_KEY", values: ["A", "A", "B"] },
  { name: "SEARCH_KEY", values: ["A", "A", "A"] },
  { name: "SESSION_SECRET", values: ["A", "B", null] },
];

function Secrets({ t, log }: { t: Words["secrets"]; log: Log }) {
  const [filled, setFilled] = useState<string[]>([]);
  const [only, setOnly] = useState(false);
  const [wanted, setWanted] = useState("");
  const missing = shop.filter(({ name, values }) => values.includes(null) && !filled.includes(name));
  const shown = shop.filter(
    ({ name, values }) => name.includes(wanted.trim().toUpperCase()) && (!only || new Set(values).size > 1),
  );
  return (
    <>
      <div className="tools">
        <label className="find">
          <Search />
          <input
            value={wanted}
            onChange={(event) => setWanted(event.target.value)}
            placeholder={t.find}
            aria-label={t.find}
          />
        </label>
        <label className="only">
          <input type="checkbox" checked={only} onChange={(event) => setOnly(event.target.checked)} />
          {t.only}
        </label>
        <span className="quiet">
          {shown.length} {t.count}
        </span>
      </div>
      <table className="sheet matrix">
        <thead>
          <tr>
            <th>{t.name}</th>
            {t.environments.map((name) => (
              <th key={name}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map(({ name, values }) => (
            <tr key={name}>
              <th scope="row">
                <bdi dir="ltr">{name}</bdi>
              </th>
              {values.map((value, index) => (
                <td key={t.environments[index]}>
                  {value ? (
                    <>
                      <i>••••</i> <kbd>{value}</kbd>
                    </>
                  ) : filled.includes(name) ? (
                    <span className="good pop">
                      <Check />
                      {t.filled}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="gap"
                      aria-label={`${t.missing}, ${t.fill}: ${name}`}
                      onClick={() => {
                        setFilled([...filled, name]);
                        log("fill", name);
                      }}
                    >
                      <span>{t.missing}</span>
                      <Plus />
                    </button>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="says" aria-live="polite">
        {missing.length === 0 && (
          <span className="good pop">
            <Check />
            {t.none}
          </span>
        )}
      </p>
    </>
  );
}

function Requests({ t, log }: { t: Words["requests"]; log: Log }) {
  const [answer, setAnswer] = useState<"waiting" | "approved" | "refused">("waiting");
  const [open, setOpen] = useState(true);
  const decide = (to: "approved" | "refused") => {
    setAnswer(to);
    log(to === "approved" ? "approve" : "refuse");
  };
  const say = (value: string) => (open ? value : "••••••••••••");
  return (
    <>
      <header>
        <div>
          <h3>
            {t.title} <span className={`badge ${answer}`}>{t[answer]}</span>
          </h3>
          <p className="quiet">{t.by}</p>
        </div>
        {answer === "waiting" && (
          <div className="buttons">
            <button type="button" className="plain" onClick={() => decide("refused")}>
              <X />
              {t.refuse}
            </button>
            <button type="button" className="solid" onClick={() => decide("approved")}>
              <Check />
              {t.approve}
            </button>
          </div>
        )}
      </header>
      <button type="button" className="link" onClick={() => setOpen(!open)}>
        {open ? <EyeOff /> : <Eye />}
        {open ? t.hide : t.show}
      </button>
      <div className="change">
        <span className="badge approved">{t.isNew}</span> <code dir="ltr">CHECKOUT_V2</code>
        <code dir="ltr" className="plus">
          + {say("on")}
        </code>
      </div>
      <div className="change">
        <span className="badge changed">{t.changed}</span> <code dir="ltr">PUBLIC_API</code>
        <code dir="ltr" className="minus">
          - {say("https://api.harborcoffee.example")}
        </code>
        <code dir="ltr" className="plus">
          + {say("https://api-v2.harborcoffee.example")}
        </code>
      </div>
      <p className="says" aria-live="polite">
        {answer === "waiting" ? (
          <span className="quiet">
            <Clock />
            {t.step}
          </span>
        ) : (
          <>
            <span className={`pop ${answer === "approved" ? "good" : "bad"}`}>
              {answer === "approved" ? <Check /> : <X />}
              {t[answer === "approved" ? "done" : "stopped"]}
            </span>{" "}
            <button type="button" className="link" onClick={() => setAnswer("waiting")}>
              {t.again}
            </button>
          </>
        )}
      </p>
    </>
  );
}

const queries = [
  {
    text: "select * from orders order by total desc",
    columns: ["id", "customer", "item", "total"],
    rows: [
      ["1042", "Rana Khalil", "Burr grinder", "189.50"],
      ["1046", "Huda Saleh", "Kettle, 1 l", "74.25"],
      ["1041", "Omar Haddad", "Ethiopia Guji, 1 kg", "42.00"],
      ["1045", "Sami Farouk", "House blend, 1 kg", "36.00"],
      ["1043", "Yusuf Nasser", "Colombia Huila", "13.75"],
    ],
  },
  {
    text: "select placed, count(*) from orders group by placed",
    columns: ["placed", "count"],
    rows: [
      ["2026-12-19", "1"],
      ["2026-12-20", "1"],
      ["2026-12-21", "2"],
      ["2026-12-22", "1"],
      ["2026-12-23", "1"],
    ],
  },
];

function Accounts({ t, log }: { t: Words["accounts"]; log: Log }) {
  const [chosen, setChosen] = useState(0);
  const [state, setState] = useState<"new" | "running" | "done">("new");
  useEffect(() => {
    if (state !== "running") return;
    const answered = setTimeout(() => setState("done"), 450);
    return () => clearTimeout(answered);
  }, [state]);
  const query = queries[chosen]!;
  return (
    <>
      <header>
        <h3>
          <bdi dir="ltr">shop-db</bdi> <span className="badge">PostgreSQL</span>{" "}
          <span className="badge refused live">{t.recorded}</span>
        </h3>
        <button
          type="button"
          className="solid"
          onClick={() => {
            setState("running");
            log("run");
          }}
        >
          <Play />
          {state === "running" ? t.running : t.run}
        </button>
      </header>
      <fieldset className="queries" dir="ltr">
        <legend className="hidden">{t.choose}</legend>
        {queries.map(({ text }, index) => (
          <label key={text}>
            <input
              type="radio"
              name="query"
              checked={index === chosen}
              onChange={() => {
                setChosen(index);
                setState("new");
              }}
            />
            <code>{text}</code>
          </label>
        ))}
      </fieldset>
      {state === "done" ? (
        <>
          <table className="sheet answer" dir="ltr">
            <thead>
              <tr>
                {query.columns.map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {query.rows.map((row) => (
                <tr key={row[0]}>
                  {row.map((value, index) => (
                    <td key={query.columns[index]}>{value}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="says quiet">
            {query.rows.length} {t.rows}
          </p>
        </>
      ) : (
        <p className="empty quiet">{state === "running" ? "…" : t.empty}</p>
      )}
    </>
  );
}

const reads = [
  58, 68, 51, 28, 33, 53, 64, 74, 58, 68, 36, 28, 71, 81, 64, 73, 84, 30, 36, 88, 70, 80, 90, 73, 37, 41, 77, 87, 97,
  79,
].map((count, index) => ({ count, index }));
const oldAfter = { "30": 9, "90": 2, "180": 0 };

function Insights({ t }: { t: Words["insights"] }) {
  const [after, setAfter] = useState<keyof typeof oldAfter>("90");
  const [day, setDay] = useState(28);
  return (
    <>
      <fieldset className="segments">
        <legend>{t.after}</legend>
        {(["30", "90", "180"] as const).map((days) => (
          <label key={days}>
            <input type="radio" name="after" checked={days === after} onChange={() => setAfter(days)} />
            {days} {t.days}
          </label>
        ))}
      </fieldset>
      <dl className="tiles">
        <div>
          <dt>{t.secrets}</dt>
          <dd>27</dd>
        </div>
        <div>
          <dt>{t.old}</dt>
          <dd key={after} className="pop">
            {oldAfter[after]}
          </dd>
        </div>
        <div>
          <dt>{t.never}</dt>
          <dd>4</dd>
        </div>
      </dl>
      <label className="chart">
        <span>
          {t.reads}
          <b>
            {t.day} {day + 1}: {reads[day]!.count}
          </b>
        </span>
        <span className="bars" aria-hidden="true">
          {reads.map(({ count, index }) => (
            <i key={index} className={index === day ? "on" : undefined} onPointerEnter={() => setDay(index)}>
              <svg viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true">
                <rect y={100 - count} width="10" height={count} />
              </svg>
            </i>
          ))}
        </span>
        <input
          type="range"
          min="0"
          max={reads.length - 1}
          value={day}
          onChange={(event) => setDay(Number(event.target.value))}
        />
      </label>
    </>
  );
}

const targets = [
  { name: "GitHub Actions", where: "harbor/web" },
  { name: "Vercel", where: "harbor-shop" },
  { name: "AWS Secrets Manager", where: "eu-central-1" },
];

function Syncs({ t, log }: { t: Words["syncs"]; log: Log }) {
  const [state, setState] = useState<"behind" | "planned" | "sending" | "same">("behind");
  useEffect(() => {
    if (state !== "sending") return;
    const sent = setTimeout(() => setState("same"), 1300);
    return () => clearTimeout(sent);
  }, [state]);
  return (
    <>
      <header>
        <div>
          <h3>{t.title}</h3>
          <p className="quiet">{t.text}</p>
        </div>
      </header>
      <ul className="rows" aria-live="polite">
        {targets.map(({ name, where }) => {
          const same = name !== "Vercel" || state === "same";
          return (
            <li key={name}>
              <CloudUpload />
              <p>
                <b dir="ltr">{name}</b>
                <code dir="ltr">{where}</code>
              </p>
              <span key={String(same)} className={`badge pop ${same ? "approved" : "changed"}`}>
                {same ? t.same : t.changes}
              </span>
              {!same && state === "behind" && (
                <button type="button" className="plain" onClick={() => setState("planned")}>
                  <Eye />
                  {t.look}
                </button>
              )}
              {!same && state !== "behind" && (
                <div className="plan">
                  <code dir="ltr">+ CHECKOUT_V2</code>
                  <code dir="ltr">~ MAPS_KEY</code>
                  {state === "sending" && <i className="going" />}
                  <button
                    type="button"
                    className="solid"
                    disabled={state === "sending"}
                    onClick={() => {
                      setState("sending");
                      log("sync");
                    }}
                  >
                    <CloudUpload />
                    {state === "sending" ? t.sending : t.send}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Rotations({ t, log }: { t: Words["rotations"]; log: Log }) {
  /** How many steps are behind us. Nothing has started at -1. */
  const [step, setStep] = useState(-1);
  const running = step >= 0 && step < t.steps.length;
  useEffect(() => {
    if (!running) return;
    const next = setTimeout(() => setStep(step + 1), 650);
    return () => clearTimeout(next);
  }, [running, step]);
  return (
    <>
      <header>
        <div>
          <h3>
            <bdi dir="ltr">shop-db</bdi> <span className="badge">PostgreSQL</span>
          </h3>
          <p className="quiet">{t.text}</p>
        </div>
        <button
          type="button"
          className="solid"
          disabled={running}
          onClick={() => {
            setStep(0);
            log("rotate");
          }}
        >
          <RotateCw className={running ? "spin" : undefined} />
          {t.now}
        </button>
      </header>
      <p className="quiet">
        {t.every} · {t.next}
      </p>
      <ol className="stages">
        {t.steps.map((text, index) => (
          <li key={text} className={index < step ? "done" : index === step ? "now" : undefined}>
            <span>{index < step ? <Check /> : index + 1}</span>
            {text}
          </li>
        ))}
      </ol>
      <p className="says" aria-live="polite">
        {step === t.steps.length && (
          <span className="good pop">
            <Check />
            {t.done}
          </span>
        )}
      </p>
    </>
  );
}

function Agents({ t, log }: { t: Words["agents"]; log: Log }) {
  const [state, setState] = useState<"waiting" | "approved" | "refused" | "stopped">("waiting");
  const decide = (to: "approved" | "refused" | "stopped") => {
    setState(to);
    log(({ approved: "agentYes", refused: "agentNo", stopped: "stop" } as const)[to]);
  };
  return (
    <>
      <header>
        <div>
          <h3>{t.title}</h3>
          <p className="quiet">
            {t.by} · {t.task}
          </p>
        </div>
        {state !== "stopped" && (
          <button type="button" className="plain danger" onClick={() => decide("stopped")}>
            <OctagonX />
            {t.stop}
          </button>
        )}
      </header>
      <div className={`change ask ${state}`}>
        <pre dir="ltr">
          <b>POST</b> api.payments.example/v1/refunds{"\n\n"}
          {'{ "order": 1042, "amount": "189.50" }'}
        </pre>
        {state === "waiting" && (
          <div className="buttons">
            <button type="button" className="plain" onClick={() => decide("refused")}>
              <X />
              {t.refuse}
            </button>
            <button type="button" className="solid" onClick={() => decide("approved")}>
              <Check />
              {t.approve}
            </button>
          </div>
        )}
      </div>
      <p className="says" aria-live="polite">
        {state === "waiting" ? (
          <span className="quiet">
            <Clock />
            {t.waiting}
          </span>
        ) : (
          <>
            <span className={`pop ${state === "approved" ? "good" : "bad"}`}>
              {state === "approved" ? <Check /> : <X />}
              {t[state]}
            </span>{" "}
            <button type="button" className="link" onClick={() => setState("waiting")}>
              {t.again}
            </button>
          </>
        )}
      </p>
    </>
  );
}

const lifetime = 90;
const issued = [
  { name: "db.harbor.internal", left: 12 },
  { name: "api.harbor.internal", left: 41 },
  { name: "cache.harbor.internal", left: 78 },
];

function Certificates({ t, log }: { t: Words["certificates"]; log: Log }) {
  const [renewed, setRenewed] = useState<string[]>([]);
  return (
    <>
      <header>
        <div>
          <h3>{t.title}</h3>
          <p className="quiet">{t.text}</p>
        </div>
      </header>
      <ul className="rows" aria-live="polite">
        {issued.map(({ name, left }) => {
          const fresh = renewed.includes(name);
          const days = fresh ? lifetime : left;
          return (
            <li key={name}>
              <BadgeCheck />
              <p>
                <b dir="ltr">{name}</b>
                <span className="quiet">
                  {days} {t.left}
                </span>
              </p>
              {fresh ? (
                <span className="badge approved pop">{t.renewed}</span>
              ) : (
                <button
                  type="button"
                  className="plain"
                  aria-label={`${t.renew}: ${name}`}
                  onClick={() => {
                    setRenewed([...renewed, name]);
                    log("renew", name);
                  }}
                >
                  <RefreshCw />
                  {t.renew}
                </button>
              )}
              <i className={`left ${days < 30 ? "soon" : ""}`}>
                <i style={{ scale: `${days / lifetime} 1` }} />
              </i>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Audit({ t, done }: { t: Words["audit"]; done: string[] }) {
  const [kind, setKind] = useState<"all" | "people" | "machines">("all");
  const events = [
    ...done.map((what) => ({ who: t.you, what, when: t.now, by: "person" })),
    ...t.before.map(([who, what, when, by]) => ({ who: who!, what: what!, when: when!, by: by! })),
  ]
    .filter(({ by }) => kind === "all" || (by === "person") === (kind === "people"))
    .slice(0, 7)
    .map((event, index) => ({ index, ...event }));
  return (
    <>
      <header>
        <div>
          <h3>{t.title}</h3>
          <p className="quiet">{t.text}</p>
        </div>
      </header>
      <fieldset className="segments">
        <legend className="hidden">{t.title}</legend>
        {(["all", "people", "machines"] as const).map((name) => (
          <label key={name}>
            <input type="radio" name="kind" checked={name === kind} onChange={() => setKind(name)} />
            {t[name]}
          </label>
        ))}
      </fieldset>
      <ul className="rows events">
        {events.map(({ index, who, what, when, by }) => (
          <li key={index}>
            {by === "person" ? <i className="face">{who.slice(0, 1)}</i> : <Bot />}
            <p>
              <b>{who}</b> <span>{what}</span>
            </p>
            <span className="quiet">{when}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The dashboard, drawn again so that it answers: the same words and colours, and data that is made up.
 * Every screen stays in the page, so that what the visitor did is still there when they come back.
 */
export function Product({ t }: { t: Words }) {
  const [screen, setScreen] = useState<Screen>("secrets");
  const [done, setDone] = useState<string[]>([]);
  const log: Log = (what, name = "") => setDone((before) => [t.audit.did[what].replace("{name}", name), ...before]);
  const drawn: Record<Screen, ReactNode> = {
    secrets: <Secrets t={t.secrets} log={log} />,
    syncs: <Syncs t={t.syncs} log={log} />,
    rotations: <Rotations t={t.rotations} log={log} />,
    accounts: <Accounts t={t.accounts} log={log} />,
    agents: <Agents t={t.agents} log={log} />,
    certificates: <Certificates t={t.certificates} log={log} />,
    requests: <Requests t={t.requests} log={log} />,
    insights: <Insights t={t.insights} />,
    audit: <Audit t={t.audit} done={done} />,
  };
  return (
    <>
      <div className="frame">
        <aside>
          <p className="company">
            <Mark />
            {t.company}
          </p>
          <p className="project">{t.project}</p>
          <nav aria-label={t.project}>
            {screens.map((name) => {
              const Icon = icons[name];
              return (
                <button key={name} type="button" aria-pressed={name === screen} onClick={() => setScreen(name)}>
                  <Icon />
                  {t.nav[name]}
                </button>
              );
            })}
          </nav>
        </aside>
        {screens.map((name) => (
          <div key={name} className="screen" hidden={name !== screen}>
            {drawn[name]}
          </div>
        ))}
      </div>
      <p className="note">{t.note}</p>
      <ul className="reasons">
        {reasons.map((name) => {
          const Icon = icons[name];
          return (
            <li key={name} className={name === screen ? "on" : undefined}>
              <Icon />
              <h2>
                <button type="button" aria-pressed={name === screen} onClick={() => setScreen(name)}>
                  {t.screens[name].title}
                </button>
              </h2>
              <p>{t.screens[name].text}</p>
            </li>
          );
        })}
      </ul>
    </>
  );
}
