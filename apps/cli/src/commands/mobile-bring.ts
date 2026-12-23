import { type ApplePlan, appleKinds, type BodyInput, contract } from "@hirz/contracts";
import { type Context, readInput } from "../command";
import { type MatchKind, packed, readMatch, withMatch } from "../mobile/match";
import { exits, usage } from "../output";
import { askHidden } from "./secrets";

const { mobile } = contract;
type Asked = {
  kind?: string;
  app?: string[];
  device?: string[];
  branch?: string;
  yes?: boolean;
  "new-certificate"?: boolean;
  message?: string;
  "password-stdin"?: boolean;
};
const kindIn = <const K extends string>(kinds: readonly K[], kind = "app-store") => {
  const found = kinds.find((one) => one === kind);
  if (!found) throw usage(`--kind is one of ${kinds.join(", ")}.`);
  return found;
};
const day = (when: string | Date) => new Date(when).toISOString().slice(0, 10);
const inPlace = ({ environment, path }: Context["place"]) => `${environment}${path === "/" ? "" : path}`;

type Step = ApplePlan["steps"][number];
const whys: Record<Step["why"], string> = {
  missing: "there is none here",
  ended: "the one here has ended",
  "ends-soon": "the one here ends in less than 30 days",
  "not-at-apple": "the one here is not at Apple, or was revoked",
  "other-certificate": "the one here is for another certificate",
  "other-devices": "the one here does not have every device",
  invalid: "the one here is no longer valid at Apple",
};
const problems: Record<ApplePlan["problems"][number]["code"], (name: string) => string> = {
  "no-app": () => "Name an app with --app, like --app com.example.shop.",
  "not-registered": (app) => `${app} is not an identifier of this team at Apple.`,
  "other-kind": (name) => `${name} is for another kind. Keep each kind in an environment or a folder of its own.`,
  "no-devices": () => "The team has no devices. Add one with --device NAME=UDID.",
  imported: (place) => `The certificate comes from ${place}. Renew it there first.`,
  unreadable: (secret) => `${secret} cannot be opened. \`hirz mobile\` says why.`,
};
const hints: Record<ApplePlan["hints"][number]["code"], (names: string[]) => string> = {
  "bring-certificate": (names) =>
    `The team has ${names.length} good ${names.length === 1 ? "certificate" : "certificates"} of this kind already, and Hirz does not have the private key. Apple allows only a few. If somebody has the .p12, or fastlane match has it, bring that with \`hirz mobile add\` or \`hirz mobile match\`.`,
  "more-apps": (names) =>
    `The team also has ${names.join(", ")}. Each extension inside the app needs a profile too: add it with --app.`,
};
const ways: Record<Step["do"], [sign: string, way: string]> = {
  make: ["+", "make a new one at Apple"],
  bring: ["↓", "bring it from Apple"],
  register: ["+", "add it at Apple"],
};
const told = ({ do: how, what, name, why }: Step) => {
  const [sign, way] = ways[how];
  return `${sign} ${what} ${name}: ${way}${what === "device" ? "" : `, because ${whys[why]}`}`;
};

/** Without `--yes` it only looks, here and at Apple. */
export async function fromApple({ out, call, project, place }: Context, asked: Asked) {
  const body: NonNullable<BodyInput<typeof mobile.applePlan>> = {
    ...place,
    kind: kindIn(appleKinds, asked.kind),
    apps: asked.app ?? [],
    devices: (asked.device ?? []).map((one) => {
      const at = one.lastIndexOf("=");
      if (at < 1) throw usage("Write a device like --device 'Phone of Sam=00008110-000A1C2E3F80801E'.");
      return { name: one.slice(0, at), udid: one.slice(at + 1) };
    }),
  };
  const plan = await call(mobile.applePlan, { project, body });
  // One more certificate takes one of few places at Apple, so a team that has some has to mean it.
  const unsure =
    !asked["new-certificate"] &&
    plan.hints.some(({ code }) => code === "bring-certificate") &&
    plan.steps.some(({ what, why }) => what === "certificate" && why === "missing");
  if (!asked.yes || unsure || plan.problems.length || !plan.steps.length) {
    out.print({ applied: false, ...plan }, () =>
      [
        ...plan.fine.map(({ what, name, until }) => `= ${what} ${name}, good until ${day(until)}`),
        ...plan.steps.map(told),
        ...plan.problems.map(({ code, name }) => problems[code](name)),
        ...(plan.problems.some(({ code }) => code === "no-app" || code === "not-registered") && plan.account.apps.length
          ? [`The team has: ${plan.account.apps.map(({ app }) => app).join(", ")}`]
          : []),
        ...plan.hints.map(({ code, names }) => hints[code](names)),
        plan.problems.length
          ? "Nothing changed."
          : asked.yes && unsure
            ? "Nothing changed. To make one more certificate all the same, add --new-certificate."
            : plan.steps.length
              ? "Nothing changed yet, here or at Apple. Add --yes to do it."
              : "There is nothing to do.",
      ].join("\n"),
    );
    return plan.problems.length || (asked.yes && unsure) ? exits.failed : exits.ok;
  }
  const { message = "" } = asked;
  const answer = await call(mobile.apple, { project, body: { ...body, message, plan: plan.id } });
  out.print({ applied: true, ...answer }, () =>
    [
      ...answer.done.map(told),
      answer.request ? "Sent for approval." : `Saved in ${inPlace(place)}.`,
      ...(answer.problem ? [`The rest was not done. ${answer.problem}`] : []),
    ].join("\n"),
  );
  return answer.problem ? exits.failed : exits.ok;
}

const matchKinds = [...appleKinds, "enterprise"] as const satisfies MatchKind[];
/** What fastlane match keeps in a repository. That stays as it is: this only reads it. */
export async function fromMatch(context: Context, given: string | undefined, asked: Asked) {
  const { out, call, project, place, env, interactive } = context;
  const source = given ?? env.MATCH_GIT_URL;
  if (!source) throw usage("Name the repository of match, or a folder with its files.");
  const kind = kindIn(matchKinds, asked.kind);
  const password = asked["password-stdin"]
    ? (await readInput()).replace(/\r?\n$/, "")
    : (env.MATCH_PASSWORD ?? (interactive ? await askHidden("Password of match: ") : undefined));
  const found = await withMatch(source, asked.branch ?? (given ? undefined : env.MATCH_GIT_BRANCH), async (folder) =>
    readMatch(folder, kind, asked.app ?? [], password),
  );
  const { seen } = found.certificate;
  const certificate = { name: seen.subject.commonName ?? "", until: seen.until.toISOString() };
  const profiles = found.profiles.map(({ profile }) => ({ app: profile.app, until: profile.until.toISOString() }));
  let request: string | null = null;
  if (asked.yes) {
    const { file, password: own } = await packed(found, kind);
    const body = {
      ...place,
      message: asked.message ?? "Import from fastlane match",
      certificate: file,
      password: own,
      profiles: found.profiles.map((one) => one.file),
    };
    ({ request } = await call(mobile.ios, { project, body }));
  }
  out.print({ applied: !!asked.yes, kind, certificate, profiles, left: found.left, request }, () =>
    [
      `+ certificate ${certificate.name}, good until ${day(certificate.until)}`,
      ...profiles.map(({ app, until }) => `+ profile ${app}, good until ${day(until)}`),
      ...found.left.map((app) => `  left out ${app}: its profile has ended, or is for another certificate`),
      request
        ? "Sent for approval."
        : asked.yes
          ? `Saved in ${inPlace(place)}. The repository of match stays as it was.`
          : "Nothing changed yet. Add --yes to do it.",
    ].join("\n"),
  );
}
