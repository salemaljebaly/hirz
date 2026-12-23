import { Copy } from "@/components/ui/copy";

const marks =
  /(^|\s)((?:#|\/\/) .*$)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\$\{?\w+\}?|\{\{.*?\}\}|<[^<>\n]{2,40}>)/gm;

/** Notes are quiet, texts and things to fill in stand out. That is all the colour a short sample needs. */
function* coloured(text: string) {
  let at = 0;
  for (const found of text.matchAll(marks)) {
    const [all, space = "", note, words] = found;
    const from = found.index + (note ? space.length : 0);
    if (from > at) yield text.slice(at, from);
    const look = note ? "text-muted" : words ? "text-good" : "text-brand";
    yield (
      <span key={from} className={look}>
        {text.slice(from, found.index + all.length)}
      </span>
    );
    at = found.index + all.length;
  }
  yield text.slice(at);
}

export const Sample = ({ text, language }: { text: string; language: string }) => (
  <div className="group/sample relative rounded-xl border border-line bg-sunken">
    <pre
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a long line scrolls, and a keyboard has to reach it
      tabIndex={0}
      data-language={language}
      className="overflow-x-auto p-4 pe-14 font-mono text-[13px] leading-relaxed"
    >
      <code>{[...coloured(text)]}</code>
    </pre>
    <div className="absolute end-1.5 top-1.5">
      <Copy value={text} />
    </div>
  </div>
);
