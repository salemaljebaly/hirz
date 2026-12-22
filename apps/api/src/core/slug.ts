import { sha256 } from "@hirz/crypto";

const arabic: Record<string, string> = {
  ...{ ا: "a", ب: "b", ت: "t", ث: "th", ج: "j", ح: "h", خ: "kh", د: "d", ذ: "dh", ر: "r", ز: "z", س: "s", ش: "sh" },
  ...{ ص: "s", ض: "d", ط: "t", ظ: "z", ع: "a", غ: "gh", ف: "f", ق: "q", ك: "k", ل: "l", م: "m", ن: "n", ه: "h" },
  ...{ و: "w", ي: "y", ى: "a", ة: "a", ء: "", پ: "p", چ: "ch", ژ: "zh", گ: "g", ک: "k", ی: "y" },
};
const digits = (text: string) => text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660));

/**
 * A readable address from a name in any language, and a short code when no
 * letter is left. The same name gives the same address, so what somebody was
 * shown before is what they get.
 */
export async function slugFor(name: string, taken: (slug: string) => Promise<boolean>): Promise<string> {
  const base = digits(name)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[\u0621-\u06cc]/g, (letter) => arabic[letter] ?? "-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const code = (time: number) => sha256(`${name}\n${time}`).slice(0, 6);
  let slug = base || code(0);
  for (let time = 1; await taken(slug); time++) slug = `${base || "x"}-${code(time)}`;
  return slug;
}
