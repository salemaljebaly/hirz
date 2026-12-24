import { dynamicKindNames, rotationKindNames, type SyncKind, syncKinds } from "@hirz/contracts";
import { ArrowLeftRight, BadgeCheck, FileKey, Fish, ScanSearch, Smartphone } from "lucide-react";
import { links } from "@/lib/links";
import type { Messages } from "@/lib/messages";

const icons = {
  certificates: BadgeCheck,
  keys: FileKey,
  leaks: ScanSearch,
  decoys: Fish,
  mobile: Smartphone,
  move: ArrowLeftRight,
};
/** Some of the services, by the names that the server knows them under. */
const shown: SyncKind[][] = [
  ["github", "aws-secrets-manager", "vercel", "cloudflare-workers", "supabase", "netlify"],
  ["gitlab", "azure-key-vault", "gcp-secret-manager", "railway", "flyio", "render", "digital-ocean-app-platform"],
];

/** The counts come from what the server offers, so the page cannot promise more than there is. */
export function More({ t }: { t: Messages["more"] }) {
  return (
    <section className="more">
      <div className="heading">
        <h2>{t.title}</h2>
        <p className="lead">{t.lead}</p>
      </div>
      <div className="bento">
        <article className="syncs">
          <h3>
            <a href={links.syncs}>{t.labels.syncs}</a>
          </h3>
          <p>
            <b>{Object.keys(syncKinds).length}</b> {t.counts.syncs}
          </p>
          <div className="belts" dir="ltr" aria-hidden="true">
            {shown.map((row) => (
              <div key={row[0]} className="belt">
                {["once", "again"].map((time) => (
                  <ul key={time}>
                    {row.map((kind) => (
                      <li key={kind}>{syncKinds[kind].title}</li>
                    ))}
                  </ul>
                ))}
              </div>
            ))}
          </div>
        </article>
        <article className="rotation">
          <h3>
            <a href={links.rotations}>{t.labels.rotations}</a>
          </h3>
          <div className="swap" aria-hidden="true">
            <svg viewBox="0 0 80 80" aria-hidden="true">
              <circle cx="40" cy="40" r="34" />
              <circle cx="40" cy="40" r="34" pathLength="1" className="run" />
            </svg>
            <div>
              <p>
                {t.labels.old} <code dir="ltr">V7m••••••</code>
              </p>
              <p>
                {t.labels.new} <code dir="ltr">kQ2••••••</code>
              </p>
            </div>
          </div>
          <p>
            <b>{rotationKindNames.length}</b> {t.counts.rotations}
          </p>
        </article>
        <article className="lease">
          <h3>
            <a href={links.dynamic}>{t.labels.dynamic}</a>
          </h3>
          <div className="pass" aria-hidden="true">
            <code dir="ltr">orders_7f2c</code>
            <span>{t.labels.ends}</span>
            <i />
          </div>
          <p>
            <b>{dynamicKindNames.length}</b> {t.counts.dynamic}
          </p>
        </article>
        {t.items.map(({ link, title, text }) => {
          const Icon = icons[link as keyof typeof icons];
          return (
            <article key={link} className="small">
              <Icon />
              <div>
                <h3>
                  <a href={links[link as keyof typeof icons]}>{title}</a>
                </h3>
                <p>{text}</p>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
