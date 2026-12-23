import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

let ready = false;
/**
 * The terminal writes style sheets and style attributes of its own while it
 * runs. Pages let only those sheets in that carry the nonce, and no attributes
 * at all. So its sheets get the nonce and its attributes are set as properties.
 * It has a setting for the document it uses, but takes the one of the page in
 * several places all the same, so this is done there.
 */
function letStylesIn() {
  if (ready) return;
  ready = true;
  const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce ?? "";
  const create = document.createElement.bind(document);
  document.createElement = (tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (tag === "style") element.nonce = nonce;
    if (tag === "span")
      element.setAttribute = (name, value) => {
        if (name === "style") element.style.cssText = value;
        else Element.prototype.setAttribute.call(element, name, value);
      };
    return element;
  };
}

/** A terminal in the colours of the page. It is loaded only where somebody looks at one. */
export async function makeTerminal(more: { fontSize?: number; readOnly?: boolean } = {}): Promise<Terminal> {
  letStylesIn();
  const { Terminal } = await import("@xterm/xterm");
  const style = getComputedStyle(document.documentElement);
  const colour = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return new Terminal({
    fontFamily: getComputedStyle(document.body).getPropertyValue("--font-geist-mono") || "monospace",
    fontSize: more.fontSize ?? 13,
    lineHeight: 1.2,
    scrollback: 10_000,
    disableStdin: !!more.readOnly,
    cursorInactiveStyle: "outline",
    screenReaderMode: false,
    // A programme chooses its colours for a dark or a light screen. Whatever it takes stays readable.
    minimumContrastRatio: 4.5,
    theme: {
      background: colour("surface"),
      foreground: colour("ink"),
      cursor: colour("ink"),
      cursorAccent: colour("surface"),
      selectionBackground: colour("info-soft"),
      black: colour("ink"),
      white: colour("muted"),
      red: colour("bad"),
      green: colour("good"),
      yellow: colour("warn"),
      blue: colour("info"),
      magenta: colour("brand"),
      cyan: colour("info"),
    },
  });
}
