import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  belongs,
  type Profile,
  pfxOf,
  readCertificate,
  readKeystore,
  readProfile,
  type Seen,
} from "@hirz/certificates";
import { environment } from "@hirz/config";
import { openMatchFile } from "@hirz/crypto";
import { exits, Stop, usage } from "../output";
import { folderForNow } from "../store";

export type MatchKind = Profile["kind"];
/** match has a folder for each kind of certificate. */
const foldersFor: Record<MatchKind, string> = {
  "app-store": "distribution",
  "ad-hoc": "distribution",
  enterprise: "enterprise",
  development: "development",
};
const stop = (message: string, hint?: string) => new Stop(message, "match_failed", exits.failed, hint);

/** The folder with what match keeps: it is here already, or it is cloned for as long as this runs. */
export async function withMatch<T>(source: string, branch: string | undefined, work: (folder: string) => Promise<T>) {
  if (existsSync(source) && statSync(source).isDirectory()) return work(source);
  if (source.startsWith("-")) throw usage(`${source} is neither a folder nor the address of a repository.`);
  const { folder, remove } = folderForNow("hirz-match");
  try {
    const only = ["--quiet", "--depth", "1", ...(branch ? ["--branch", branch] : [])];
    const child = Bun.spawn(["git", "clone", ...only, "--", source, folder], {
      stdio: ["inherit", "ignore", "pipe"],
      env: { ...environment(), ...(!process.stdin.isTTY && { GIT_TERMINAL_PROMPT: "0" }) },
    });
    const said = await new Response(child.stderr).text();
    if ((await child.exited) !== 0)
      throw stop(
        `Git could not get the repository: ${
          said
            .trim()
            .split("\n")
            .at(-1)
            // An address can hold a password.
            ?.replace(/\/\/[^/@\s]+@/g, "//") ?? ""
        }`,
        "Clone it yourself and name the folder.",
      );
    return await work(folder);
  } finally {
    remove();
  }
}

type Given = { name: string; data: string };
export type Matched = {
  certificate: { seen: Seen; key: string };
  profiles: { profile: Profile; file: Given }[];
  /** There, and not for this certificate, or ended. */
  left: string[];
};
const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile() && !`${one.parentPath}/`.includes("/.git/"))
    .map((one) => join(one.parentPath, one.name));
/** `profiles/appstore/AppStore_com.example.shop.mobileprovision`, and the same with `_tvos` at its end. */
const isForPhone = (path: string) => path.endsWith(".mobileprovision") && !/_(tvos|catalyst|macos)\./.test(path);
const reads = (read: () => unknown) => {
  try {
    read();
    return true;
  } catch {
    return false;
  }
};

/** What signs the apps of one kind, out of the files of match. */
export function readMatch(folder: string, kind: MatchKind, apps: string[], password: string | undefined): Matched {
  const all = files(folder);
  /** Some keep it in a storage that locks it already, and then the files are plain. */
  const open = (path: string, fits: (plain: Buffer) => boolean) => {
    const bytes = readFileSync(path);
    if (fits(bytes)) return bytes;
    if (password === undefined)
      throw stop("These files are locked with a password.", "Set MATCH_PASSWORD, or use --password-stdin.");
    try {
      return openMatchFile(password, bytes, fits);
    } catch {
      throw stop(`The password does not open ${basename(path)}.`);
    }
  };
  const now = Date.now();
  const certificates = all
    .filter((path) => path.endsWith(".cer") && basename(dirname(path)) === foldersFor[kind])
    .map((path) => {
      const seen = readCertificate(open(path, (plain) => reads(() => readCertificate(plain))));
      return { seen, path: path.replace(/cer$/, "p12") };
    })
    .filter(({ seen, path }) => seen.until.getTime() > now && existsSync(path));
  const profiles = all
    .filter(isForPhone)
    .map((path) => {
      const bytes = open(path, (plain) => reads(() => readProfile(plain)));
      return { profile: readProfile(bytes), file: { name: basename(path), data: bytes.toString("base64") } };
    })
    .filter(({ profile: { kind: own, app } }) => own === kind && (!apps.length || apps.includes(app)));
  const missing = apps.filter((app) => !profiles.some(({ profile }) => profile.app === app));
  if (missing.length) throw stop(`There is no ${kind} profile for ${missing.join(", ")}.`);

  const works = ({ until, certificates }: Profile, fingerprint: string) =>
    until.getTime() > now && certificates.includes(fingerprint);
  // A team that has changed its certificate still has the old one there. The one that signs the most apps counts.
  const [best] = certificates
    .map((one) => ({ ...one, for: profiles.filter(({ profile }) => works(profile, one.seen.fingerprint)) }))
    .sort((a, b) => b.for.length - a.for.length || b.seen.until.getTime() - a.seen.until.getTime());
  if (!best)
    throw stop(
      `There is no ${foldersFor[kind]} certificate that is still good, with its key.`,
      "For another kind use --kind, like `--kind development`.",
    );
  const { fingerprint, pem } = best.seen;
  let key = "";
  const own = (plain: Buffer) => {
    const text = plain.toString("latin1");
    // Under the name .p12 match keeps the plain key that it made, and the real .p12 that somebody imported.
    if (text.startsWith("-----BEGIN")) key = text;
    else {
      const entry = readKeystore(plain, "").entries.find((one) => one.certificate?.fingerprint === fingerprint);
      key = entry?.open("") ?? "";
    }
    return belongs(key, pem);
  };
  try {
    open(best.path, (plain) => {
      try {
        return own(plain);
      } catch {
        return false;
      }
    });
  } catch {
    throw stop(
      `The key in ${basename(best.path)} does not open.`,
      "When it has a password of its own, bring it with `hirz mobile add`.",
    );
  }
  const newest = new Map<string, Matched["profiles"][number]>();
  for (const one of best.for) {
    const { app, until } = one.profile;
    if (until > (newest.get(app)?.profile.until ?? new Date(0))) newest.set(app, one);
  }
  const kept = [...newest.values()].sort((a, b) => (a.profile.app < b.profile.app ? -1 : 1));
  return {
    certificate: { seen: best.seen, key },
    profiles: kept,
    left: [...new Set(profiles.map(({ profile }) => profile.app))].filter((app) => !newest.has(app)),
  };
}

/** The certificate and its key in the one file that Xcode knows, under a new password. */
export async function packed({ certificate: { seen, key } }: Matched, kind: MatchKind) {
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  const bytes = await pfxOf({ certificate: seen.pem, chain: "", key }, password, seen.subject.commonName);
  return { file: { name: `${foldersFor[kind]}.p12`, data: Buffer.from(bytes).toString("base64") }, password };
}
