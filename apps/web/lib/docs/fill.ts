/** What a reader told the documentation about their own server. Empty until they do. */
export type Mine = { server: string; project: string };
export const nobody: Mine = { server: "", project: "" };

/** Both go into commands that people paste into a terminal, so nothing else than an address and a name gets in. */
export function serverOf(text: string) {
  const found = text.trim().match(/^(https?:\/\/)?([a-z0-9][a-z0-9.-]*(?::\d{1,5})?)\/*$/i);
  return found ? `${found[1] ?? "https://"}${found[2]}`.toLowerCase() : undefined;
}
export const projectOf = (text: string) => text.trim().match(/^[a-z0-9][a-z0-9-]*$/)?.[0];

const address = /https:\/\/(?:hirz|secrets)\.example\.com/g;
const host = /\bsecrets\.example\.com\b/g;
/** Only where `shop` is the project. At another product, or as the name of something else, it stays. */
const project =
  /((?:--project |(?<!--set )\bproject=|\bproject: |HIRZ_PROJECT=|hirz link |hirz:\/\/|\/v1\/projects\/))shop\b/g;

/** Whether a sample has something of the reader in it. */
export const canFill = (text: string) => [address, host, project].some((one) => text.search(one) >= 0);

/** A sample with the reader's own server and project in place of those of the example. */
export function fill(text: string, mine: Mine) {
  const server = serverOf(mine.server);
  const name = projectOf(mine.project);
  let result = text;
  if (server) {
    const { hostname } = new URL(server);
    result = result.replace(address, () => server).replace(host, () => hostname);
  }
  if (name) result = result.replace(project, (_, before) => `${before}${name}`);
  return result;
}
