/** What a SCIM message changes, worked out on plain objects. The dialects of Okta, Entra ID and JumpCloud all end here. */
export type Resource = Record<string, unknown>;
export class WrongMessage extends Error {
  constructor(
    readonly scimType: string,
    message: string,
  ) {
    super(message);
  }
}
const isObject = (value: unknown): value is Resource => !!value && typeof value === "object" && !Array.isArray(value);
/** Names in SCIM do not care about capitals. */
const keyIn = (at: Resource, name: string) =>
  Object.keys(at).find((key) => key.toLowerCase() === name.toLowerCase()) ?? name;
export const read = (at: Resource, name: string): unknown => at[keyIn(at, name)];

type Path = { attribute: string; filter?: { name: string; value: string }; sub?: string };
export function readPath(text: string): Path {
  // An extension is written as a URN, and the attribute comes after its last colon.
  const urn = /^(urn:[\w:.-]+:2\.0:\w+)(?::(.+))?$/i.exec(text);
  if (urn) return { attribute: urn[1]!, ...(urn[2] && { sub: urn[2] }) };
  const parts = /^([\w$-]+)(?:\[\s*([\w.$-]+)\s+eq\s+"?([^"\]]*)"?\s*\])?(?:\.([\w$-]+))?$/i.exec(text);
  if (!parts) throw new WrongMessage("invalidPath", "This path is not understood.");
  const [, attribute, name, value, sub] = parts;
  return { attribute: attribute!, ...(name && { filter: { name, value: value! } }), ...(sub && { sub }) };
}
/** `userName eq "x"`, the only question directories ask. */
export function readFilter(text: string | undefined) {
  if (!text) return;
  const parts = /^\s*([\w.]+)(?:\[[^\]]*\]\.value)?\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(text);
  if (!parts) throw new WrongMessage("invalidFilter", 'Only `attribute eq "value"` is understood.');
  return { attribute: parts[1]!.toLowerCase(), value: JSON.parse(`"${parts[2]}"`) as string };
}
const same = (item: unknown, { name, value }: { name: string; value: string }) =>
  String(isObject(item) ? read(item, name) : item).toLowerCase() === value.toLowerCase();
const equal = (a: unknown, b: unknown) =>
  isObject(a) && isObject(b) && read(a, "value") !== undefined
    ? read(a, "value") === read(b, "value")
    : JSON.stringify(a) === JSON.stringify(b);

type Operation = { op: string; path?: string | undefined; value?: unknown };
export function patchResource(resource: Resource, operations: Operation[]): Resource {
  const next = structuredClone(resource);
  for (const { op: given, path, value } of operations) {
    const op = given.toLowerCase();
    if (!["add", "replace", "remove"].includes(op))
      throw new WrongMessage("invalidSyntax", "This operation is not known.");
    if (path) change(next, readPath(path), op, value);
    else if (isObject(value))
      // Without a path every key is one, and may itself be written as a path.
      for (const [key, item] of Object.entries(value)) change(next, readPath(key), op, item);
    else throw new WrongMessage("invalidValue", "There is neither a path nor an object.");
  }
  return next;
}
function change(at: Resource, { attribute, filter, sub }: Path, op: string, value: unknown) {
  const key = keyIn(at, attribute);
  if (filter) {
    const list = Array.isArray(at[key]) ? (at[key] as unknown[]) : [];
    if (op === "remove" && !sub) {
      at[key] = list.filter((item) => !same(item, filter));
      return;
    }
    let found = list.find((item) => same(item, filter)) as Resource | undefined;
    if (!found && op !== "remove") {
      found = { [filter.name]: filter.value };
      list.push(found);
    }
    if (found) put(found, sub, op, value);
    at[key] = list;
    return;
  }
  if (sub) {
    if (!isObject(at[key])) at[key] = {};
    put(at[key] as Resource, sub, op, value);
    return;
  }
  if (Array.isArray(at[key]) || (Array.isArray(value) && op !== "replace")) {
    const list = Array.isArray(at[key]) ? (at[key] as unknown[]) : [];
    const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
    if (op === "add") at[key] = [...list, ...items.filter((item) => !list.some((old) => equal(old, item)))];
    else if (op === "replace") at[key] = items;
    // Entra ID names whom to remove in the value; others mean the whole list.
    else at[key] = items.length ? list.filter((old) => !items.some((item) => equal(old, item))) : [];
    return;
  }
  if (op === "remove") delete at[key];
  else if (isObject(at[key]) && isObject(value)) Object.assign(at[key] as Resource, value);
  else at[key] = value;
}
function put(at: Resource, sub: string | undefined, op: string, value: unknown) {
  if (!sub) {
    if (isObject(value)) Object.assign(at, value);
    return;
  }
  if (op === "remove") delete at[keyIn(at, sub)];
  else at[keyIn(at, sub)] = value;
}

const enterprise = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
/** The few things we need from everything they send. */
export function understand(resource: Resource) {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const emails = (read(resource, "emails") as Resource[] | undefined) ?? [];
  const main =
    emails.find((e) => read(e, "primary") === true || text(read(e, "primary")).toLowerCase() === "true") ?? emails[0];
  const userName = text(read(resource, "userName"));
  const name = read(resource, "name");
  const full = isObject(name)
    ? text(read(name, "formatted")) || [text(read(name, "givenName")), text(read(name, "familyName"))].join(" ").trim()
    : "";
  const active = read(resource, "active");
  const more = read(resource, enterprise);
  const attributes: Record<string, string> = {};
  for (const key of ["department", "division", "costCenter", "organization", "employeeNumber"]) {
    const value = isObject(more) ? text(read(more, key)) : "";
    if (value) attributes[key] = value.slice(0, 200);
  }
  const title = text(read(resource, "title"));
  if (title) attributes.title = title.slice(0, 200);
  return {
    userName,
    externalId: text(read(resource, "externalId")) || null,
    email: (text(main && read(main, "value")) || userName).toLowerCase(),
    name: text(read(resource, "displayName")) || full || userName,
    // Entra ID sends this as a word.
    active: active === undefined ? true : String(active).toLowerCase() === "true",
    attributes,
  };
}
