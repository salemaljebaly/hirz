import { dynamicKindNames, rotationKindNames, syncKinds } from "@hirz/contracts";
import Image from "next/image";
import { links } from "@/lib/links";
import { home, type Locale, messages } from "@/lib/messages";
import approvalDark from "../../../docs/pictures/approval-dark.png";
import approvalLight from "../../../docs/pictures/approval-light.png";
import databaseDark from "../../../docs/pictures/database-dark.png";
import databaseLight from "../../../docs/pictures/database-light.png";
import insightsDark from "../../../docs/pictures/insights-dark.png";
import insightsLight from "../../../docs/pictures/insights-light.png";
import secretsDark from "../../../docs/pictures/secrets-dark.png";
import secretsLight from "../../../docs/pictures/secrets-light.png";
import { CopyCommand } from "./copy-command";
import { Amulet, Mark, Place, Seals, Tick } from "./drawings";
import { ScrollStage } from "./scroll-stage";

/** The same pictures of the real product as in the README. `bun run pictures` makes them again. */
const pictures = {
  secrets: [secretsLight, secretsDark],
  approval: [approvalLight, approvalDark],
  database: [databaseLight, databaseDark],
  insights: [insightsLight, insightsDark],
} as const;

/** Counted from what the server offers, so the page cannot promise more than there is. */
const counts = {
  syncs: [Object.keys(syncKinds).length, links.syncs],
  rotations: [rotationKindNames.length, links.rotations],
  dynamic: [dynamicKindNames.length, links.dynamic],
} as const;

export function Landing({ locale }: { locale: Locale }) {
  const t = messages[locale];
  const other: Locale = locale === "ar" ? "en" : "ar";
  return (
    <>
      <a href="#content" className="skip">
        {t.nav.skip}
      </a>
      <header className="top">
        <a href={home[locale]} className="brand">
          <Mark />
          {locale === "ar" ? "حِرز" : "Hirz"}
        </a>
        <nav aria-label={t.nav.label}>
          {(["sealed", "agents", "open", "run"] as const).map((id) => (
            <a key={id} href={`#${id}`} className="wide">
              {t.nav[id]}
            </a>
          ))}
          <a href={links.docs}>{t.nav.docs}</a>
          <a href={links.repository} className="wide">
            {t.nav.github}
          </a>
          <a href={home[other]} hrefLang={other} lang={other}>
            {t.nav.language}
          </a>
        </nav>
      </header>

      <main id="content">
        <ScrollStage className="hero">
          <div className="words">
            <h1>{t.hero.title}</h1>
            <p className="lead">{t.hero.lead}</p>
            <p className="actions">
              <a href="#start" className="button">
                {t.hero.start}
              </a>
              <a href={links.docs} className="button quiet">
                {t.hero.docs}
              </a>
            </p>
            <p className="name">{t.hero.name}</p>
          </div>
          <Amulet label={t.hero.art} />
        </ScrollStage>

        <ScrollStage className="sealed" id="sealed" pinned>
          <h2>{t.sealed.title}</h2>
          <div className="stage">
            <Seals label={t.sealed.art} />
            <ul className="caption" aria-hidden="true">
              {t.sealed.steps.map(({ name }) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>
          <ol>
            {t.sealed.steps.map(({ title, text }, index) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
                {index === t.sealed.steps.length - 1 && <a href={links.encryption}>{t.sealed.more}</a>}
              </li>
            ))}
          </ol>
        </ScrollStage>

        <section className="agents" id="agents">
          <div className="heading">
            <h2>{t.agents.title}</h2>
            <p className="lead">{t.agents.lead}</p>
          </div>
          <ScrollStage className="lane" aria-hidden="true">
            <div className="stop">{t.agents.agent}</div>
            <div className="gate">
              <Mark />
            </div>
            <div className="stop">{t.agents.service}</div>
            <div className="track">
              <div className="request">
                <b>{t.agents.request}</b>
                <span className="without">{t.agents.without}</span>
                <span className="with">{t.agents.with}</span>
              </div>
            </div>
          </ScrollStage>
          <ul className="beats">
            {t.agents.beats.map(({ title, text }) => (
              <li key={title}>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ul>
          <div className="proof">
            <p>{t.agents.proof}</p>
            <p>
              {t.agents.limit} <a href={links.containers}>{t.agents.more}</a>
            </p>
          </div>
        </section>

        <section className="tour">
          <h2>{t.tour.title}</h2>
          {t.tour.items.map(({ picture, title, text, alt }) => {
            const [light, dark] = pictures[picture as keyof typeof pictures];
            return (
              <article key={picture} className={picture}>
                <div>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
                <picture>
                  <source media="(prefers-color-scheme: dark)" srcSet={dark.src} />
                  <Image src={light} alt={alt} />
                </picture>
              </article>
            );
          })}
        </section>

        <section className="open" id="open">
          <div className="heading">
            <h2>{t.open.title}</h2>
            <p className="lead">{t.open.lead}</p>
          </div>
          <ScrollStage className="ledger">
            <table>
              <thead>
                <tr>
                  <th>{t.open.feature}</th>
                  <th>{t.open.elsewhere}</th>
                  <th>{t.open.here}</th>
                </tr>
              </thead>
              <tbody>
                {t.open.rows.map(([feature, usual]) => (
                  <tr key={feature}>
                    <th scope="row">{feature}</th>
                    <td>{usual}</td>
                    <td>
                      <Tick />
                      {t.open.included}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollStage>
          <p className="note">{t.open.note}</p>
        </section>

        <section className="run" id="run">
          <div className="heading">
            <h2>{t.run.title}</h2>
            <p className="lead">{t.run.lead}</p>
          </div>
          <ScrollStage className="places">
            {t.run.places.map(({ kind, title, text }) => (
              <article key={kind}>
                <Place kind={kind} />
                <h3>{title}</h3>
                <p>{text}</p>
                <a href={links[kind as "laptop"]} aria-label={`${t.run.guide}: ${title}`}>
                  {t.run.guide}
                </a>
              </article>
            ))}
          </ScrollStage>
        </section>

        <section className="more">
          <h2>{t.more.title}</h2>
          <ul className="counts">
            {(["syncs", "rotations", "dynamic"] as const).map((what) => (
              <li key={what}>
                <a href={counts[what][1]}>
                  <b>{counts[what][0]}</b>
                  {t.more.counts[what]}
                </a>
              </li>
            ))}
          </ul>
          <ul className="items">
            {t.more.items.map(({ link, title, text }) => (
              <li key={link}>
                <h3>
                  <a href={links[link as "keys"]}>{title}</a>
                </h3>
                <p>{text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="status">
          <h2>{t.status.title}</h2>
          <div>
            <p>{t.status.text}</p>
            <a href={links.review}>{t.status.more}</a>
          </div>
        </section>

        <section className="start" id="start">
          <h2>{t.start.title}</h2>
          <p className="lead">{t.start.lead}</p>
          <CopyCommand copy={t.start.copy} copied={t.start.copied} />
        </section>
      </main>

      <footer>
        <a href={home[locale]} className="brand">
          <Mark />
          {locale === "ar" ? "حِرز" : "Hirz"}
        </a>
        <a href={links.docs}>{t.nav.docs}</a>
        <a href={links.repository}>{t.nav.github}</a>
        <a href={links.licence}>{t.footer.licence}</a>
        <a href={links.security}>{t.footer.security}</a>
        <a href={home[other]} hrefLang={other} lang={other}>
          {t.nav.language}
        </a>
      </footer>
    </>
  );
}
