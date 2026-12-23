import { entropy, isRandom, isStandIn, wordiness } from "./values";

/** A secret that only its name gives away: `DB_PASSWORD=…`, `"apiKey": "…"`, `Authorization: Bearer …`. */
export type Named = { rule: "password" | "token" | "key"; name: string; at: number; value: string };

const hint = /secret|token|passw|pwd|passphrase|credential|creds|key|auth/gi;
/** What follows says that it is something about the secret, not the secret. */
const about = new Set(
  "id ids uid guid name names url urls uri endpoint host hostname domain file files filename path dir folder location type types kind length size len bytes bits count limit max min hash digest checksum fingerprint thumbprint label title text hint placeholder field column param params parameter prefix suffix format pattern regex version algorithm alg expiry expires expiration ttl age lifetime at date time policy policies rule rules status state error message msg description ref reference arn selector header headers index map set class style event events pressed down up press code codes provider issuer source strategy store manager service required enabled disabled visible validator factory handler callback helper util utils request response scope scopes audience group role user username email method mode option options config settings schema template reset forgot change confirm confirmation usage count chars charset alphabet words board boards stroke strokes frame frames distance interval word binding bindings officer reader".split(
    " ",
  ),
);
/** Keys and tokens that are not secret, or that are not keys to anything. */
const open = new Set(
  "hash hashed websocket authenticity antiforgery nonce public pub publishable primary foreign sort partition idempotency idempotent csrf xsrf cache accessor keyboard schema sequence bucket object registry route query translation i18n locale issuer selector react row column event hot shortcut anchor site measurement tracking analytics cursor continuation page pagination next previous dedup deduplication syntax lexer parser".split(
    " ",
  ),
);
const weakValues =
  /^(?:pass(?:word|wd)?|postgres(?:ql)?|root|admin(?:istrator)?|test(?:ing|er)?|secret|guest|user(?:name)?|mysql|redis|mongo|minio(?:admin)?|default|none|null|nil|true|false|empty|string|token|key|value|demo|local(?:host)?|dev(?:elopment)?|abc|foo|bar|baz|qwerty|letmein|welcome|required|optional|text|hidden|current|new|old|sa|rabbitmq|keycloak|grafana|api|bearer|basic|undefined|unset|yes|no|on|off|\d{1,8})[\d!_-]{0,4}$/i;

const wordsOf = (name: string) =>
  (name.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? []).map((word) => word.toLowerCase());
const isPassword = /^(?:.*pass(?:word|wd|phrase)s?|.*pwd|pass)$/;
const isToken = /(?:secret|token|credentials?|creds)s?$|^auth(?:orization)?$/;
const isKey = /key$/;
function kindOf(name: string): Named["rule"] | undefined {
  const words = wordsOf(name);
  while (words.length > 1 && /^\d+$/.test(words.at(-1)!)) words.pop();
  if (!words.length || about.has(words.at(-1)!) || words.some((word) => open.has(word))) return;
  if (words.some((word) => isPassword.test(word))) return "password";
  // `my_secret_do_not_commit` still holds one.
  if (words.some((word) => isToken.test(word))) return "token";
  if (words.length > 1 && isKey.test(words.at(-1)!)) return "key";
  return isKey.test(words[0] ?? "") && words[0] !== "key" ? "key" : undefined;
}

const nameLetter = /[\w.$-]/;
/** From the end of a name to the beginning of what it is given. */
const given =
  /(["'`\])]{0,3})[ \t]{0,40}(?::?[ \t]{0,3}(?:string|str|String|&(?:'static )?str|Optional\[str\])[ \t]{0,3}(?==))?(=>|:{1,3}=|[?.+|]=|=(?!=)|:(?![:/])|,|>|(?= ))[ \t]{0,20}(?:(?<=>)\r?\n[ \t]{0,60})?/y;
/** The name and the value stand beside each other: `<add key="ApiPassword" value="…" />`, `- name: PASSWORD\n  value: …`. */
const pair = /["']?(?:\r?\n[ \t]*value:[ \t]*|[ \t]+value=)/y;
const scheme = /(?:Basic|Bearer|Token|ApiKey|Bot|SSWS|Digest)[ \t]+/iy;
const quoted = /(?:[bru@$]{0,2})(["'`])((?:(?!\1)[^\n\\]|\\.){4,2000})\1/y;
const bare = /[^\s"'`<>;,(){}[\]\\|&]{4,2000}/y;
const at = (pattern: RegExp, text: string, from: number) => {
  pattern.lastIndex = from;
  return pattern.exec(text);
};

/** Files where a plain word after `password =` is a value and nothing else. */
const settings =
  /(?:^|\/)\.?env(?:\.[\w.-]+)?$|\.(?:env|ini|properties|conf|cfg|cnf|toml|tf|tfvars|hcl|npmrc|pypirc|netrc)$/i;
const structured = /\.(?:ya?ml|json5?|xml|config|plist)$/i;
/** Made-up passwords belong in tests and pages of documentation. A token there is worth a look all the same. */
const practice =
  /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|mocks?|__mocks__|examples?|samples?|docs?|testdata|e2e|stories)(?:\/|$)|[._-](?:test|spec|fixture|mock|stories|example|sample|template|dist)\.|\.(?:md|mdx|rst|adoc|po|pot)$/i;

function isValue(kind: Named["rule"], value: string, name: string, path: string, isQuoted: boolean): boolean {
  if (isStandIn(value) || /:\/\/|^[\w.+-]+@[\w-]+\.[\w.]+$|^urn:|^0x[0-9a-f]{1,8}$|\s|===|=[\w$]+\./i.test(value))
    return false;
  if (/^\.{0,2}\//.test(value) && !isRandom(value)) return false;
  // A file, a host or a name of something in a program.
  if (/^[\w-]+(?:\.[A-Za-z][\w-]*)+$/.test(value) && wordiness(value) > 0.6) return false;
  if (/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return entropy(value) > 2.5;
  // A pattern that looks for secrets.
  if (/\(\?[:=!<]|\\[wdsb]|\]\{\d|\]\+/.test(value)) return false;
  // Words with a number at the end are a name: `prod-eu-12`, `rc-2023-04`.
  const parts = value.split(/[-_.:/+=~]/);
  const dense = parts.some(
    (part) => part.length >= 8 && ((/\d/.test(part) && /[A-Za-z]/.test(part)) || (part.length >= 15 && isRandom(part))),
  );
  const random =
    (isRandom(value) &&
      (dense || (value.length >= 24 && entropy(value) > 3.9 && /\d/.test(value)) || /^\d+$/.test(value))) ||
    parts.some((part) => part.length >= 20 && isRandom(part));
  if (kind === "key") return random && value.length >= 20;
  if (random) return true;
  if (kind === "token") return false;
  if (practice.test(path) || value.length < 8 || weakValues.test(value)) return false;
  if (
    name
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .includes(value.toLowerCase().replace(/[^a-z]/g, "") || "?")
  )
    return false;
  const plain = settings.test(path);
  if (!isQuoted && !plain && !structured.test(path)) return false;
  if (plain) return true;
  // In a program, `field-password` and `user.password` are names. A person's password mixes.
  const mixed = [/[a-z]/, /[A-Z]/, /\d/, /[^\w.\- ]/].filter((one) => one.test(value)).length;
  return mixed >= 3 || (mixed === 2 && /\d|[^\w.\- ]/.test(value) && !/^[a-z]+(?:[-_.][a-z\d]+)+$/i.test(value));
}

export function* named(text: string, path: string): Generator<Named> {
  let done = 0;
  for (const { index } of text.matchAll(hint)) {
    if (index < done) continue;
    let from = index;
    while (from > 0 && index - from < 80 && nameLetter.test(text[from - 1]!)) from--;
    let to = index;
    while (to < text.length && to - index < 80 && nameLetter.test(text[to]!)) to++;
    // `key:value` of a dotted name ends before the sign, a sentence before its full stop.
    while (to > index && /[.$-]/.test(text[to - 1]!)) to--;
    done = to;
    const name = text.slice(from, to);
    const kind = kindOf(name);
    if (!kind) continue;
    const beside = at(pair, text, to);
    const next = beside ?? at(given, text, to);
    if (!next) continue;
    const [all, close, sign = "="] = next;
    // `f("password", "…")` gives one. A list of names does not, and a space does only after an option.
    if (sign === "," && (!/["'`]/.test(close ?? "") || text[from - 2] === "[")) continue;
    if (sign === ">" && text[from - 1] !== "<") continue;
    if (sign === "" && !name.startsWith("--")) continue;
    const start = to + all.length;
    const inQuotes = at(quoted, text, start);
    let value = inQuotes ? inQuotes[2]! : (at(bare, text, start)?.[0] ?? "");
    if (sign === "," && !inQuotes) continue;
    let place = inQuotes ? start + inQuotes[0].lastIndexOf(value) : start;
    const kindOfHeader = at(scheme, value.length && inQuotes ? value : text, inQuotes ? 0 : start);
    if (kindOfHeader) {
      place += kindOfHeader[0].length;
      value = inQuotes ? value.slice(kindOfHeader[0].length) : (at(bare, text, place)?.[0] ?? "");
    }
    if (!value) continue;
    // A call or a field of a program, not a value.
    if (!inQuotes && /[([]/.test(text[place + value.length] ?? "")) continue;
    value = value.replace(/[.,:]+$/, "");
    if (isValue(kind, value, name, path, !!inQuotes || text[from - 1] === ";"))
      yield { rule: kind, name, at: place, value };
  }
}
