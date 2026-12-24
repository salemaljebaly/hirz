export type Part = { name: string; in: "path" | "query"; needed: boolean };
/** What a request needs to be written down. It is made from the contract. */
export type Shape = { id: string; method: string; path: string; parts: Part[]; body?: string };
export type Values = Record<string, string>;

/** For a shell: what has only harmless letters stays as it is. */
const quoted = (text: string) => (/^[\w./:@%+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);
const oneLine = (json: string) => {
  try {
    return JSON.stringify(JSON.parse(json));
  } catch {
    return json;
  }
};
const filled = ({ parts }: Shape, values: Values, place: Part["in"]) =>
  parts
    .filter((one) => one.in === place && values[one.name])
    .map(({ name }): [string, string] => [name, values[name]!]);

export function curlOf(shape: Shape, values: Values, body: string) {
  const path = shape.path.replace(/\{(\w+)\}/g, (all, name) => (values[name] ? encodeURIComponent(values[name]) : all));
  const query = new URLSearchParams(filled(shape, values, "query")).toString();
  const method = shape.method === "GET" ? "" : `-X ${shape.method} `;
  return [
    `curl -fsS ${method}"$HIRZ_URL"${quoted(path + (query && `?${query}`))}`,
    '-H "Authorization: Bearer $HIRZ_TOKEN"',
    ...(shape.body === undefined ? [] : ['-H "Content-Type: application/json"', `-d ${quoted(oneLine(body))}`]),
  ].join(" \\\n  ");
}
export function commandOf(shape: Shape, values: Values, body: string) {
  const given = [...filled(shape, values, "path"), ...filled(shape, values, "query")];
  return [
    `hirz call ${shape.id}`,
    ...given.map(([name, value]) => quoted(`${name}=${value}`)),
    ...(shape.body === undefined ? [] : [`--body ${quoted(oneLine(body))}`]),
  ].join(" ");
}
