import { basename } from "node:path";
import { ApiError, androidNames, type BodyInput, contract, type MobileApp, type mobileProblems } from "@hirz/contracts";
import { type Context, command, readInput } from "../command";
import { appModule, isSetUp, readKeyProperties, setUp } from "../mobile/android";
import { definesIn, isFlutterIpa, keepDefines, takesDefines } from "../mobile/flutter";
import { prepare, signingIn } from "../mobile/ios";
import { readFastlaneEnv, storesIn } from "../mobile/stores";
import { exits, usage } from "../output";
import { fromApple, fromMatch } from "./mobile-bring";
import { type Around, runOptions, runWith } from "./run";
import { askHidden, givenFile } from "./secrets";

const { mobile } = contract;
type Android = Omit<NonNullable<BodyInput<typeof mobile.android>>, "environment">;
type Ios = Omit<NonNullable<BodyInput<typeof mobile.ios>>, "environment">;
type Asked = {
  alias?: string;
  "key-id"?: string;
  issuer?: string;
  owner?: string;
  message?: string;
  "password-stdin"?: boolean;
};

const problems: Record<(typeof mobileProblems)[number], string> = {
  "not-allowed": "you may not read it",
  "not-a-file": "is text and not a file",
  unreadable: "cannot be read: it is damaged, or another kind of file",
  "needs-password": "is missing",
  "wrong-password": "does not open the file",
  "wrong-key-password": "does not open the key",
  "needs-alias": "is missing, and the keystore has more than one name for it",
  "no-such-key": "names a key that is not in the keystore",
  "no-key": "holds no private key",
  ended: "has ended",
  "ends-soon": "ends in less than 30 days",
  "other-certificate": "was made for another certificate",
  "other-team": "belongs to another team than the certificate",
  "needs-key-id": "is missing",
  "needs-issuer": "is missing",
};
const day = (when: string) => when.slice(0, 10);
const linesOf = ({ android, ios }: MobileApp) => [
  ...(android?.key ? [["Android", `${android.key.alias} (${android.key.owner})`, day(android.key.until)]] : []),
  ...(android?.play ? [["Google Play", android.play.account ?? android.play.file.name, ""]] : []),
  ...(ios?.certificate ? [["iOS", ios.certificate.owner, day(ios.certificate.until)]] : []),
  ...(ios?.profiles ?? []).map(({ secret, profile }) => [
    "  profile",
    profile ? `${profile.app}, ${profile.kind}` : secret,
    profile ? day(profile.until) : "",
  ]),
  ...(ios?.store ? [["App Store", `key ${ios.store.keyId ?? "?"}`, ""]] : []),
];

/** Shows what is there. Ends with an error when a build would fail, so a pipeline can ask before it builds. */
async function check({ out, call, project, place }: Context) {
  const { apps } = await call(mobile.show, { project, query: { environment: place.environment } });
  const app = apps.find(({ path }) => path === place.path);
  const wrong = [app?.android, app?.ios].flatMap((one) => one?.problems ?? []);
  out.print(app ?? { path: place.path, android: null, ios: null }, () =>
    app
      ? [
          out.table(linesOf(app), ["", "", "UNTIL"]),
          ...wrong.map(({ code, secret }) => `${secret} ${problems[code]}.`),
        ].join("\n")
      : "Nothing here signs an app yet. Bring the files with `hirz mobile add <file> …`.",
  );
  const others = apps.filter(({ path }) => path !== place.path).map(({ path }) => path);
  if (!app && others.length) out.note(`There are apps in ${others.join(", ")}. Name one with --path.`);
  return !app || wrong.some(({ code }) => code !== "ends-soon") ? exits.failed : exits.ok;
}

async function add(context: Context, given: string[], asked: Asked) {
  const { out, call, project, place, interactive } = context;
  if (!given.length) throw usage("Name the files, like `hirz mobile add upload.jks` or `android/key.properties`.");
  const piped = asked["password-stdin"] ? (await readInput()).replace(/\r?\n$/, "") : undefined;
  const android: Partial<Android> = {};
  const ios: Partial<Ios> & { profiles: NonNullable<Ios["profiles"]> } = { profiles: [] };
  const says: string[] = [];
  for (const path of given) {
    if (/^\.env(\.|$)/.test(basename(path))) {
      const { file, id, issuer } = readFastlaneEnv(path);
      Object.assign(ios, { storeKey: file, storeKeyId: id, ...(issuer && { storeIssuer: issuer }) });
      says.push(`the key ${id} of App Store Connect`);
      continue;
    }
    const written = basename(path) === "key.properties" ? readKeyProperties(path) : undefined;
    const file = givenFile(written?.keystore ?? path);
    let password = written?.password ?? piped;
    let seen = await call(mobile.check, { project, body: { file, ...(password && { password }) } });
    if (!seen.opened) {
      if (password) throw usage(`The password does not open ${file.name}.`);
      if (!interactive) throw usage(`${file.name} needs its password. Send it with --password-stdin.`);
      password = await askHidden(`Password of ${file.name}: `);
      seen = await call(mobile.check, { project, body: { file, password } });
      if (!seen.opened) throw usage(`The password does not open ${file.name}.`);
    }
    says.push(file.name);
    if (seen.kind === "keystore")
      Object.assign(android, {
        keystore: file,
        password,
        ...((asked.alias ?? written?.alias) && { alias: asked.alias ?? written?.alias }),
        ...(written?.keyPassword && { keyPassword: written.keyPassword }),
      });
    else if (seen.kind === "play-account") android.play = file;
    else if (seen.kind === "certificate") Object.assign(ios, { certificate: file, password: password ?? "" });
    else if (seen.kind === "profile") ios.profiles.push(file);
    else if (seen.kind === "store-key") ios.storeKey = file;
    else throw usage(`${file.name} is no keystore, certificate, provisioning profile, or key of a store.`);
  }
  if (asked["key-id"]) ios.storeKeyId = asked["key-id"];
  if (asked.issuer) ios.storeIssuer = asked.issuer;
  const body = { ...place, message: asked.message ?? "" };
  const answers = [];
  if (Object.keys(android).length) {
    const save = () => call(mobile.android, { project, body: { ...body, ...android } });
    try {
      answers.push(await save());
    } catch (error) {
      if (!interactive || !isAbout(error, "keyPassword")) throw error;
      android.keyPassword = await askHidden("The key has a password of its own: ");
      answers.push(await save());
    }
  }
  if (Object.keys(ios).length > 1 || ios.profiles.length)
    answers.push(await call(mobile.ios, { project, body: { ...body, ...ios } }));
  const [waiting, written] = [answers.some(({ request }) => request), answers.some(({ commit }) => commit)];
  out.print(answers, () =>
    waiting
      ? "Sent for approval."
      : written
        ? `Saved ${says.join(", ")} in ${place.environment}${place.path === "/" ? "" : place.path}. \`hirz mobile\` shows what is there.`
        : "Everything is there already.",
  );
}
const isAbout = (error: unknown, field: string) =>
  error instanceof ApiError &&
  (error.details.problems as { field: string }[] | undefined)?.some((one) => one.field === `body.${field}`);

async function make({ out, call, project, place }: Context, { owner, message = "" }: Asked) {
  if (!owner) throw usage('Say whose app it is, like `hirz mobile new --owner "Harbor Coffee"`.');
  const answer = await call(mobile.android, { project, body: { ...place, message, make: { owner } } });
  out.print(
    answer,
    answer.request
      ? "Sent for approval."
      : "A new keystore is kept. An app that is in Google Play already has to go on with its own.",
  );
}

function setup({ out }: Context) {
  const changed = setUp(process.cwd());
  out.print({ changed }, () =>
    changed.length
      ? [...changed.map((file) => `Written: ${file}`), "Put this into Git. It holds no secret."].join("\n")
      : "This app is set up already.",
  );
}

/** The program gets the keystore, and on a Mac a keychain, the profiles and the settings of Xcode as well. */
async function build(context: Context, args: string[], options: Parameters<typeof runWith>[2] & { define?: string[] }) {
  if (!args.length) throw usage("Name a program after `--`, like `hirz mobile run -- flutter build appbundle`.");
  const { out } = context;
  const app = appModule(process.cwd());
  const names = [...(context.link?.define ?? []), ...(options.define ?? []).flatMap((one) => one.split(","))];
  const around: Around = async (loaded, held) => {
    if (loaded.files[androidNames.keystore] && app && !isSetUp(app.file))
      out.note("The Android app does not use the keystore yet. Run `hirz mobile setup` once.");
    const words: string[] = [];
    const env = storesIn(loaded, held);
    const defines = definesIn(loaded, [...new Set(names)], held);
    if (defines) {
      env.HIRZ_DART_DEFINES = defines;
      if (takesDefines(args)) words.push(`--dart-define-from-file=${defines}`);
    }
    const signing = process.platform === "darwin" ? signingIn(loaded) : undefined;
    if (!signing) return { env, words, end: async () => {} };
    const { packed, trusted, ...ready } = await prepare(signing, held());
    if (!trusted)
      out.note(
        `This Mac does not trust ${signing.certificate.name}. If signing fails, open Xcode once, or install the intermediate certificates from apple.com/certificateauthority.`,
      );
    // Flutter packs with settings of its own unless it is told which.
    if (packed && isFlutterIpa(args)) words.push(`--export-options-plist=${packed}`);
    return { env: { ...env, ...ready.env }, words, end: ready.end };
  };
  return runWith(context, args, options, around);
}

/** Without names it shows them. */
function define({ out, link }: Context, names: string[]) {
  const kept = names.length ? keepDefines(link, names).define : (link?.define ?? []);
  out.print({ define: kept }, () =>
    [
      kept.length ? `Goes into the app: ${kept.join(", ")}.` : "Nothing goes into the app.",
      ...(names.length ? ["Everybody who has the app can read these values. Put the change into Git."] : []),
    ].join("\n"),
  );
}

const works = {
  check: "Show what signs the app, until when, and what is wrong. The same as without a word",
  add: "Keep a keystore, .p12, .mobileprovision, .p8, the JSON of Google Play, android/key.properties or ios/fastlane/.env",
  apple: "Make or renew the certificate and the profiles at Apple. Shows what it would do first",
  match: "Bring what fastlane match keeps in a repository. Shows it first",
  new: "Make a keystore for an Android app that is in no store yet",
  define: "Name the values that go into a Flutter app itself, as dart-defines",
  setup: "Let the Gradle build of this folder use the keystore. Once for each app",
  run: "Start flutter, gradle, xcodebuild or fastlane with everything it needs to sign",
};
export const mobileCommand = command({
  name: "mobile",
  about: "Sign Android and iOS apps with files that stay in Hirz",
  takes: `[${Object.keys(works).join(" | ")}] …`,
  options: {
    alias: { type: "string", about: "With add: the key in the keystore, when there is more than one" },
    "password-stdin": {
      type: "boolean",
      about: "With add and match: read the password of the file from standard input",
    },
    "key-id": { type: "string", about: "With add: the key id of a .p8, when its file has another name" },
    issuer: { type: "string", about: "With add: the issuer id of App Store Connect" },
    owner: { type: "string", about: "With new: the name in the certificate" },
    kind: { type: "string", about: "With apple and match: app-store (without a word), ad-hoc or development" },
    app: { type: "string", multiple: true, about: "With apple and match: the bundle id of an app. Can be repeated" },
    device: { type: "string", multiple: true, about: "With apple: a device that may run the app, NAME=UDID" },
    branch: { type: "string", about: "With match: the branch of the repository" },
    yes: {
      type: "boolean",
      short: "y",
      about: "With apple and match: do it. Without this you only see what would change",
    },
    "new-certificate": {
      type: "boolean",
      about: "With apple: make one although the team has some that are not here",
    },
    define: { type: "string", multiple: true, about: "With run: more values that go into a Flutter app: A,B" },
    message: { type: "string", short: "m", about: "Why" },
    ...runOptions,
  },
  examples: [
    "hirz mobile",
    "hirz mobile add android/key.properties",
    "hirz mobile setup",
    "hirz mobile add distribution.p12 Shop.mobileprovision AuthKey_2X9R4HXF34.p8 --issuer <id>",
    "hirz mobile apple --app com.example.shop",
    "hirz mobile match git@github.com:example/certificates.git",
    "hirz mobile define API_URL FLAVOR",
    "hirz mobile run -- flutter build appbundle",
    "hirz mobile run -- flutter build ipa",
    "hirz mobile run -- bundle exec fastlane beta",
  ],
  async run(context, [work = "check", ...args], options) {
    // Everything after `--` belongs to the program.
    if (work === "run") return build(context, args, options);
    if (work === "check") return check(context);
    if (work === "add") return add(context, args, options);
    if (work === "apple") return fromApple(context, options);
    if (work === "match") return fromMatch(context, args[0], options);
    if (work === "define") return define(context, args);
    if (work === "new") return make(context, options);
    if (work === "setup") return setup(context);
    throw usage(
      [
        `\`hirz mobile ${work}\` does not exist. There are:`,
        ...Object.entries(works).map(([name, about]) => `  ${name.padEnd(10)} ${about}`),
      ].join("\n"),
    );
  },
});
