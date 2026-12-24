"use client";
import {
  BadgeCheck,
  Bot,
  ChartNoAxesColumn,
  Check,
  Clock,
  Eye,
  EyeOff,
  Inbox,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { Messages } from "@/lib/messages";
import { Mark } from "./drawings";

type Words = Messages["product"];
const screens = ["secrets", "requests", "accounts", "insights"] as const;
type Screen = (typeof screens)[number];
const icons = { secrets: KeyRound, requests: Inbox, accounts: SquareTerminal, insights: ChartNoAxesColumn };
const otherIcons = [RefreshCw, RotateCw, Bot, BadgeCheck, ScrollText];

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

function Secrets({ t }: { t: Words["secrets"] }) {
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
                      onClick={() => setFilled([...filled, name])}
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

function Requests({ t }: { t: Words["requests"] }) {
  const [answer, setAnswer] = useState<"waiting" | "approved" | "refused">("waiting");
  const [open, setOpen] = useState(true);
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
            <button type="button" className="plain" onClick={() => setAnswer("refused")}>
              <X />
              {t.refuse}
            </button>
            <button type="button" className="solid" onClick={() => setAnswer("approved")}>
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

function Accounts({ t }: { t: Words["accounts"] }) {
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
        <button type="button" className="solid" onClick={() => setState("running")}>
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

/** The dashboard, drawn again so that it answers: the same words and colours, and data that is made up. */
export function Product({ t }: { t: Words }) {
  const [screen, setScreen] = useState<Screen>("secrets");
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
          <ul aria-hidden="true">
            {t.nav.others.map((name, index) => {
              const Icon = otherIcons[index]!;
              return (
                <li key={name}>
                  <Icon />
                  {name}
                </li>
              );
            })}
          </ul>
        </aside>
        <div className="screen" key={screen}>
          {screen === "secrets" && <Secrets t={t.secrets} />}
          {screen === "requests" && <Requests t={t.requests} />}
          {screen === "accounts" && <Accounts t={t.accounts} />}
          {screen === "insights" && <Insights t={t.insights} />}
        </div>
      </div>
      <p className="note">{t.note}</p>
      <ul className="reasons">
        {screens.map((name) => (
          <li key={name} className={name === screen ? "on" : undefined}>
            <h2>
              <button type="button" aria-pressed={name === screen} onClick={() => setScreen(name)}>
                {t.screens[name].title}
              </button>
            </h2>
            <p>{t.screens[name].text}</p>
          </li>
        ))}
      </ul>
    </>
  );
}
