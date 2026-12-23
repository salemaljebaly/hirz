/**
 * Tells a value that somebody made at random from one that somebody wrote.
 * Nothing here knows where a value stands. That is for whoever asks.
 */

/** The letter pairs that are usual in words. They are 96 of 100 pairs in English text, and 38 of 100 in random letters. */
const pairs = new Set(
  "abcdfgilmnprstuvy baeijlorsu caehiklorstu dadeilopsu eabcdefglmnpqrstvwxy faefiloru gehilnorsu haeiortu iabcdefglmnoprstvz jaes kaeis ladeilostuy mabegilmop nacdefgilnopstuvy obcdfgiklmnoprstuvw paeilmoprstu qu racdegiklmnorstuvy sacehiloprstuvy tacehiloprstuy ubcdefgilmnprst vaegi waehiosw xampt ynops ze"
    .split(" ")
    .flatMap(([first, ...rest]) => rest.map((next) => `${first}${next}`)),
);

/** How many bits one character of a text tells. */
export function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const letter of text) counts.set(letter, (counts.get(letter) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}

/** From 0 for random letters to 1 for words. Texts with few letters tell nothing and get 0. */
export function wordiness(text: string): number {
  let all = 0;
  let usual = 0;
  // `getHTTPServer` and `get-http-server` are words. Digits and signs end one.
  for (const [word] of text.matchAll(/[A-Z]?[a-z]+|[A-Z]+/g)) {
    const small = word.toLowerCase();
    for (let i = 1; i < small.length; i++) {
      all++;
      if (pairs.has(small.slice(i - 1, i + 1))) usual++;
    }
  }
  return all < 5 ? 0 : usual / all;
}

const standIns =
  /example|sample|placeholder|dummy|change[-_ ]?(?:me|it)|replace[-_ ]?(?:me|this|with)|redacted|removed|your[-_ ]?|my[-_](?:secret|token|key|password|api)|insert[-_ ]|put[-_ ]your|goes[-_ ]?here|(?:token|secret|password|key|string)[-_ ]?here|not[-_ ]?(?:a[-_ ])?(?:real|secret)|todo[-_ ]|fixme|lorem|undefined|foobar|deadbeefdeadbeef/i;
const rows = ["abcdefghijklmnopqrstuvwxyz", "01234567890123456789", "qwertyuiop", "asdfghjkl", "abcdef0123456789"];
/** The share of a text that runs along the alphabet, the numbers or a keyboard. */
function inARow(text: string): number {
  const small = text.toLowerCase();
  let covered = 0;
  for (let from = 0; from < small.length; ) {
    let most = 0;
    for (const row of rows) {
      let at = row.indexOf(small[from]!);
      let length = 0;
      while (at >= 0 && at < row.length && small[from + length] === row[at]) {
        at++;
        length++;
      }
      most = Math.max(most, length);
    }
    if (most >= 5) covered += most;
    from += Math.max(most, 1);
  }
  return covered / text.length;
}

/** A text that stands where a secret goes: `xxxx`, `<your token>`, `${TOKEN}`, `changeme`. */
export function isStandIn(text: string): boolean {
  if (/^[\s*.#_=/\\|+-]*$/.test(text)) return true;
  // Something that a program fills in later.
  if (/\$\{|\$\(|\{\{|\}\}|<%|%>|^\$+[\w{(]|^%\w+%$|^<[^>]*>$|^\[[^\]]*\]$|^\{[^}]*\}$|^@\w+@$/.test(text)) return true;
  if (/^(?:process\.env|os\.environ|env\.|var\.|local\.|secrets?\.|vault[:.]|op:\/\/|ref\+|arn:)/i.test(text))
    return true;
  if (standIns.test(text)) return true;
  // The same character over and over, or the same few.
  if (/(.)\1{7,}/.test(text) && entropy(text.replace(/(.)\1{7,}/g, "$1")) * text.length < 80) return true;
  if (
    (/^(.{1,4}?)\1{3,}/.exec(text)?.[0].length ?? 0) > text.length / 2 ||
    /x{5,}$|^x{5,}|\*{3,}|\.{3,}|…|#{4,}/i.test(text)
  )
    return true;
  return inARow(text) > 0.4;
}

/** A value that nobody would write by hand. */
export function isRandom(text: string): boolean {
  if (text.length < 12)
    return (
      text.length >= 10 && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d.*\d/.test(text) && wordiness(text) < 0.5
    );
  if (/^\d+$/.test(text)) return text.length >= 15 && entropy(text) > 2.2;
  const bits = entropy(text);
  if (/^[0-9a-f-]+$/i.test(text) && /\d/.test(text)) return bits > 2.6;
  // A text as long as the alphabet cannot tell more than its length allows.
  if (bits < Math.min(3.9, Math.log2(text.length) * 0.75)) return false;
  const digits = text.match(/\d/g)?.length ?? 0;
  // Digits all over a text are no word, whatever the letters between them say.
  if (digits >= 4 && (text.match(/\d(?=\D)|\D(?=\d)/g)?.length ?? 0) >= 6) return true;
  const words = wordiness(text);
  if (words > 0.74) return false;
  if (digits >= 2) return true;
  if (digits === 1 && /[a-z]/.test(text) && /[A-Z].*[A-Z]/.test(text)) return words < 0.66;
  // Without digits it takes more to be sure: capitals inside words, and pairs that no language has.
  return text.length >= 16 && /[a-z][A-Z]/.test(text) && /[A-Z]{2}|[A-Z][a-z]?[A-Z]/.test(text) && words < 0.62;
}
