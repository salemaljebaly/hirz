/** The places on a keyboard, as the numbers that a PC has given them since 1984. What is printed there is for the server to know. */
const row = (first: number, codes: string) => codes.split(" ").map((code, index) => [code, first + index] as const);
const extended = (pairs: Record<string, number>) =>
  Object.entries(pairs).map(([code, key]) => [code, 0xe000 | key] as const);
const letters = (text: string) => [...text].map((letter) => `Key${letter}`).join(" ");
const digits = "Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0";

const places = new Map<string, number>([
  ...row(0x01, `Escape ${digits} Minus Equal Backspace Tab`),
  ...row(0x10, `${letters("QWERTYUIOP")} BracketLeft BracketRight Enter ControlLeft`),
  ...row(0x1e, `${letters("ASDFGHJKL")} Semicolon Quote Backquote ShiftLeft Backslash`),
  ...row(0x2c, `${letters("ZXCVBNM")} Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock`),
  ...row(0x3b, "F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock"),
  ...row(0x47, "Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd"),
  ...row(0x4f, "Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal"),
  ...row(0x56, "IntlBackslash F11 F12"),
  ...extended({
    ...{ NumpadEnter: 0x1c, ControlRight: 0x1d, NumpadDivide: 0x35, PrintScreen: 0x37, AltRight: 0x38 },
    ...{ Home: 0x47, ArrowUp: 0x48, PageUp: 0x49, ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50 },
    ...{ PageDown: 0x51, Insert: 0x52, Delete: 0x53, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d },
  }),
]);
export const keyOf = (code: string) => places.get(code);
