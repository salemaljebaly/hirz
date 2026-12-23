import { BadRequest } from "@hirz/certificates";
import { DOMParser, type Element } from "@xmldom/xmldom";

/** The names of the languages that Windows writes its questions in. */
export const spaces = {
  soap: "http://www.w3.org/2003/05/soap-envelope",
  addressing: "http://www.w3.org/2005/08/addressing",
  security: "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd",
  trust: "http://docs.oasis-open.org/ws-sx/ws-trust/200512",
  policy: "http://schemas.microsoft.com/windows/pki/2009/01/enrollmentpolicy",
  enrolment: "http://schemas.microsoft.com/windows/pki/2009/01/enrollment",
  schema: "http://www.w3.org/2001/XMLSchema-instance",
};
type Space = keyof typeof spaces;
export const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[one]!);

export type Envelope = {
  action: string;
  id: string;
  password?: string;
  /** The first element with this name in the body. */
  find(space: Space, name: string): Element | undefined;
  text(space: Space, name: string): string | undefined;
};
export function readEnvelope(xml: string): Envelope {
  const no = new BadRequest("This is not a SOAP 1.2 message.");
  if (/<!DOCTYPE/i.test(xml)) throw no;
  const errors: string[] = [];
  let root: Element | null;
  try {
    root = new DOMParser({
      onError: (level, message) => void (level !== "warning" && errors.push(message)),
    }).parseFromString(xml, "text/xml").documentElement;
  } catch {
    throw no;
  }
  if (!root || errors.length || root.namespaceURI !== spaces.soap || root.localName !== "Envelope") throw no;
  const first = (from: Element, space: Space, name: string) =>
    from.getElementsByTagNameNS(spaces[space], name).item(0) ?? undefined;
  const text = (from: Element | undefined, space: Space, name: string) =>
    (from && first(from, space, name)?.textContent?.trim()) || undefined;
  const [header, body] = [first(root, "soap", "Header"), first(root, "soap", "Body")];
  if (!body) throw no;
  const password = text(header, "security", "Password");
  return {
    action: text(header, "addressing", "Action") ?? "",
    id: text(header, "addressing", "MessageID") ?? "",
    ...(password && { password }),
    find: (space, name) => first(body, space, name),
    text: (space, name) => text(body, space, name),
  };
}
export const writeEnvelope = (action: string, to: string, body: string) =>
  `<s:Envelope xmlns:s="${spaces.soap}" xmlns:a="${spaces.addressing}"><s:Header><a:Action s:mustUnderstand="1">${action}</a:Action>${to && `<a:RelatesTo>${escaped(to)}</a:RelatesTo>`}</s:Header><s:Body xmlns:xsi="${spaces.schema}">${body}</s:Body></s:Envelope>`;
/** What went wrong, for programs that show the reason to a person. */
export const writeFault = (to: string, problem: string, ours = false) =>
  writeEnvelope(
    `${spaces.addressing}/fault`,
    to,
    `<s:Fault><s:Code><s:Value>s:${ours ? "Receiver" : "Sender"}</s:Value></s:Code><s:Reason><s:Text xml:lang="en">${escaped(problem)}</s:Text></s:Reason></s:Fault>`,
  );
