import { links } from "@/lib/links";
import { home, type Locale, messages } from "@/lib/messages";
import { CopyCommand } from "./copy-command";
import { Mark, Seals, Tick } from "./drawings";
import { More } from "./more";
import { Pattern } from "./pattern";
import { Place } from "./places";
import { Product } from "./product";
import { ScrollStage } from "./scroll-stage";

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
        <section className="hero">
          <Pattern />
          <Mark />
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
        </section>

        <section className="product">
          <Product t={t.product} />
        </section>

        <ScrollStage className="sealed" id="sealed">
          <div className="pin">
            <div className="steps">
              <h2>{t.sealed.title}</h2>
              <ol>
                {t.sealed.steps.map(({ title, text }, index) => (
                  <li key={title}>
                    <h3>{title}</h3>
                    <p>
                      {text} {index === t.sealed.steps.length - 1 && <a href={links.encryption}>{t.sealed.more}</a>}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
            <div className="scene" aria-hidden="true">
              <div className="space">
                <Seals />
                <div className="paper file" dir="ltr">
                  <b>{t.sealed.papers.file}</b>
                  <code>
                    MAIL_FROM=hello@shop
                    <br />
                    DB_PASSWORD=hunter2
                    <br />
                    SEARCH_KEY=search
                  </code>
                </div>
                <div className="paper chat">
                  <p>{t.sealed.papers.chat}</p>
                  <p>{t.sealed.papers.answer}</p>
                </div>
                <div className="paper memo" dir="ltr">
                  {t.sealed.papers.note}
                </div>
                {["from-file", "from-chat", "from-memo"].map((from) => (
                  <code key={from} className={`word ${from}`}>
                    hunter2
                  </code>
                ))}
              </div>
              <div className="stored">
                <span>{t.sealed.stored}</span>
                <code dir="ltr">
                  <i>hunter2</i>
                  <i>q8Zt0vK1xR…c4Wm9=</i>
                </code>
                <ul>
                  {t.sealed.steps.slice(1).map(({ name }) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </ScrollStage>

        <section className="agents" id="agents">
          <div className="heading">
            <h2>{t.agents.title}</h2>
            <p className="lead">{t.agents.lead}</p>
          </div>
          <ScrollStage className="lane" aria-hidden="true">
            <div className="party terminal">
              <h3>{t.agents.agent}</h3>
              <code dir="ltr">$ hirz with helper -- my-agent</code>
              <p>{t.agents.task}</p>
              <p>{t.agents.asks}</p>
              <p className="late">{t.agents.sees}</p>
            </div>
            <div className="gate">
              <Mark />
              <p>{t.agents.gate}</p>
            </div>
            <div className="party service">
              <h3>{t.agents.service}</h3>
              <code dir="ltr">api.payments.example</code>
              <p className="late">{t.agents.done}</p>
              <code className="late" dir="ltr">
                200 OK
              </code>
            </div>
            <div className="track">
              <div className="request" dir="ltr">
                <code>POST /v1/refunds</code>
                <code className="without">
                  Authorization: <bdi>{t.agents.without}</bdi>
                </code>
                <code className="with">
                  Authorization: <bdi>{t.agents.with}</bdi>
                </code>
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

        <section className="open" id="open">
          <div className="heading middle">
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
                    <td>
                      <s>{usual}</s>
                    </td>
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
          <div className="places">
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
          </div>
        </section>

        <More t={t.more} />

        <section className="status">
          <h2>{t.status.title}</h2>
          <div>
            <p>{t.status.text}</p>
            <a href={links.review}>{t.status.more}</a>
          </div>
        </section>

        <section className="start" id="start">
          <Pattern />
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
        <p>{t.footer.name}</p>
      </footer>
    </>
  );
}
