import { createPrivateKey, X509Certificate } from "node:crypto";
import { join } from "node:path";
import { type Answer, contract, revokeReasons } from "@hirz/contracts";
import { type Context, command } from "../command";
import { replaceFile } from "../files";
import { exits, Stop, usage } from "../output";

const { certificates } = contract;
type Found = Answer<typeof certificates.list>["items"][number];
type Details = Answer<typeof certificates.get>;
type Place = Pick<Context, "call" | "project">;
export type Wish = { names: string[]; rule?: string | undefined; reason?: string | undefined };

const same =
  ({ names, rule }: Wish) =>
  (one: Found) =>
    one.names.length === names.length &&
    names.every((name) => one.names.includes(name)) &&
    (rule === undefined || one.profile?.name === rule);
/** The certificate here that is for exactly these names: a good one, one on its way, one that failed. The newest first. */
async function find({ call, project }: Place, wish: Wish) {
  const { items } = await call(certificates.list, { project, query: { search: wish.names[0]!, limit: 200 } });
  const fits = items.filter(same(wish)).toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return [["good", "ending"], ["ordering"], ["failed"]]
    .map((states) => fits.find(({ state, hasKey }) => hasKey && states.includes(state)))
    .find((one) => one);
}
const notSigned = ({ name, authority, versions }: Details) =>
  new Stop(
    `${authority?.name ?? "The authority"} did not sign the certificate for ${name}. ${versions[0]?.problem ?? ""}`.trim(),
    "not_signed",
    exits.failed,
    `\`hirz cert renew ${name}\` tries again.`,
  );
/**
 * Finds the certificate or has it issued. Without one, somebody has to say yes first.
 * One that an authority refused is asked for again only after `patience`, because
 * most of them shut out whoever asks for the same thing over and over.
 */
export async function certificateFor(place: Place, wish: Wish, patience = 0) {
  const found = await find(place, wish);
  if (found?.state === "failed") {
    const at = { project: place.project, certificate: found.id };
    const it = await place.call(certificates.get, at);
    if (Date.now() - Date.parse(it.versions[0]!.createdAt) < patience) throw notSigned(it);
    return place.call(certificates.renew, { ...at, body: {} });
  }
  // Whoever comes again has perhaps done what the authority waited for.
  if (found?.state === "ordering" && !patience)
    await place.call(certificates.renew, { project: place.project, certificate: found.id, body: {} });
  if (found) return { certificate: found, request: null };
  const { names, rule: profile, reason } = wish;
  return place.call(certificates.create, {
    project: place.project,
    body: { names, ...(profile && { profile }), ...(reason && { reason }) },
  });
}
/** What a server reads: its certificate with everybody up to the root, and the private key. */
export async function filesOf({ call, project }: Place, id: string) {
  const answer = await call(certificates.files, { project, certificate: id, body: {} });
  if (!answer.key) throw new Stop("The private key of this certificate is not here.", "no_key", exits.failed);
  return { ...answer, full: answer.certificate + answer.chain, key: answer.key };
}
/** Whether these files hold that certificate and the key that belongs to it. */
export function isPair(pem: string, key: string, fingerprint: string | null) {
  try {
    const it = new X509Certificate(pem);
    return it.fingerprint256 === fingerprint && it.checkPrivateKey(createPrivateKey(key));
  } catch {
    return false;
  }
}

const waits = (request: string | null) =>
  new Stop(
    "Somebody has to say yes first.",
    "approval_needed",
    exits.conflict,
    `The request is ${request}. Run the same command again afterwards.`,
  );

/** Another authority signs it. That takes some seconds, or until somebody has looked at it there. */
async function arrival({ call, project, out }: Context, { id, name }: Pick<Found, "id" | "name">, seconds: number) {
  const until = Date.now() + seconds * 1000;
  let said = "";
  for (;;) {
    const it = await call(certificates.get, { project, certificate: id });
    const [last] = it.versions;
    if (last?.state === "failed") throw notSigned(it);
    if (last?.state !== "ordering") return it;
    const records = last.records.map(({ name, type, value }) => `  ${name}  ${type}  ${value}`);
    const now = records.length
      ? [`Write this into DNS, so ${it.authority?.name} sees that the name is yours:`, ...records].join("\n")
      : `${it.authority?.name} is signing it.`;
    if (now !== said) out.note(now);
    said = now;
    if (Date.now() >= until)
      throw new Stop(
        `The certificate for ${name} is not here yet.`,
        "not_yet",
        exits.unavailable,
        "It goes on without you. Run `hirz cert get` with the same names later.",
      );
    await Bun.sleep(Math.min(2000, Math.max(0, until - Date.now())));
  }
}

type Asked = { wait: number; rule?: string | undefined; reason?: string | undefined; out?: string | undefined };
type Work = (context: Context, names: string[], asked: Asked) => Promise<number | void>;
async function write(context: Context, one: Pick<Found, "id" | "name" | "version" | "endsAt">, folder: string) {
  const { full, key, root } = await filesOf(context, one.id);
  const name = one.name.replace(/^\*/, "wildcard").replace(/[^\w.-]+/g, "-");
  const files = { certificate: join(folder, `${name}.crt`), key: join(folder, `${name}.key`) };
  replaceFile(files.key, key, { mode: 0o600 });
  replaceFile(files.certificate, full, { mode: 0o644 });
  const trust = root && join(folder, "root.crt");
  if (trust) replaceFile(trust, root, { mode: 0o644 });
  const answer = { ...files, root: trust, version: one.version, endsAt: one.endsAt };
  context.out.print(answer, [files.certificate, files.key, ...(trust ? [trust] : [])].join("\n"));
}
const one = async (context: Context, names: string[]) => {
  const { items } = await context.call(certificates.list, {
    project: context.project,
    query: { search: names[0]!, limit: 200 },
  });
  // From the clearest to the vaguest: its id, exactly these names, the first name. One that is still good comes first.
  const isGood = ({ state }: Found) => state === "good" || state === "ending";
  const ways = [({ id }: Found) => id === names[0], same({ names }), ({ name }: Found) => name === names[0]];
  const good = ways.map((way) => items.filter((it) => isGood(it) && way(it))).find((some) => some.length);
  const fits = good ?? items.filter(({ id, name }) => id === names[0] || name === names[0]);
  const [first, second] = fits;
  if (!first) throw new Stop(`There is no certificate for ${names[0]}.`, "not_found", exits.notFound);
  if (second)
    throw new Stop(
      `There are several certificates for ${names[0]}.`,
      "several",
      exits.usage,
      `Use the id of one:\n${fits.map(({ id, authority, version }) => `  ${id}  ${authority?.name ?? "from elsewhere"}, version ${version}`).join("\n")}`,
    );
  return first;
};
const works: Record<string, { about: string; work: Work }> = {
  list: {
    about: "The certificates of the project, those that end first at the top",
    work: async ({ out, call, project }) => {
      const { items } = await call(certificates.list, { project, query: { limit: 200 } });
      out.print(items, () =>
        out.table(
          items.map((it) => [
            it.name,
            it.state,
            it.endsAt?.slice(0, 10) ?? "",
            it.nextTryAt ? "by itself" : "",
            it.authority?.name ?? "",
          ]),
          ["NAME", "STATE", "ENDS", "RENEWED", "SIGNED BY"],
        ),
      );
    },
  },
  get: {
    about: "Write a certificate and its key into files. It is made when there is none",
    work: async (context, names, { out: folder = ".", wait, ...wish }) => {
      const { certificate, request } = await certificateFor(context, { names, ...wish });
      if (!certificate) throw waits(request);
      const here = certificate.state === "ordering" ? await arrival(context, certificate, wait) : certificate;
      return write(context, here, folder);
    },
  },
  renew: {
    about: "Make a new one with a new key, before its time",
    work: async (context, names, { wait }) => {
      const { id, name } = await one(context, names);
      const body = {};
      const answer = await context.call(certificates.renew, { project: context.project, certificate: id, body });
      if (!answer.certificate) throw waits(answer.request);
      const now = await arrival(context, answer.certificate, wait);
      context.out.print(now, `${name} is renewed. This is version ${now.version}.`);
    },
  },
  revoke: {
    about: "Take one back, so that nobody accepts it any more",
    work: async (context, names, { reason = "" }) => {
      const { id, name } = await one(context, names);
      const known = reason ? revokeReasons.find((it) => it === reason) : "unspecified";
      if (!known) throw usage(`The reason is one of ${revokeReasons.join(", ")}.`);
      const answer = await context.call(certificates.revoke, {
        project: context.project,
        certificate: id,
        body: { reason: known },
      });
      context.out.print(answer, `${name} is revoked.`);
    },
  },
};
export const cert = command({
  name: "cert",
  about: "Get certificates for servers and programs, renew them and take them back",
  takes: `<${Object.keys(works).join(" | ")}> [<name>…]`,
  options: {
    out: { type: "string", about: "For get: the folder for the files" },
    wait: { type: "string", about: "For get and renew: the seconds that another authority may take. 300 is the usual" },
    rule: { type: "string", about: "For get: the rule, when the project has several" },
    reason: { type: "string", about: "For get: what those read who say yes. For revoke: why, such as keyCompromise" },
  },
  examples: [
    "hirz cert get api.shop.internal www.shop.internal --out /etc/nginx/tls",
    "hirz cert list",
    "hirz cert renew api.shop.internal",
    "hirz cert revoke api.shop.internal --reason keyCompromise",
  ],
  async run(context, [what = "list", ...names], { out, rule, reason, wait = "300" }) {
    const it = Object.hasOwn(works, what) ? works[what] : undefined;
    if (!it)
      throw usage(
        [
          `${what} is not something for a certificate. There is:`,
          ...Object.entries(works).map(([w, { about }]) => `  ${w.padEnd(10)} ${about}`),
        ].join("\n"),
      );
    if (!names.length && what !== "list") throw usage("Name a certificate. `hirz cert list` shows them.");
    if (!/^\d{1,6}$/.test(wait)) throw usage("--wait is a number of seconds.");
    return it.work(context, names, { out, rule, reason, wait: Number(wait) });
  },
});
