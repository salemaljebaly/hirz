import { awsKeysHere } from "./aws";
import { azureHere } from "./azure";
import { gcpHere } from "./gcp";
import { ask, type Environment, type Fetch, soon } from "./http";

/** A place for files at a cloud. A file is sent and read in a stream, because a backup can be larger than the memory. */
export type Storage = {
  put(name: string, path: string): Promise<void>;
  get(name: string, path: string): Promise<void>;
  names(): Promise<string[]>;
  remove(name: string): Promise<void>;
};
const hour = 3600;
const text = (response: Response) => response.text();
const every = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<${name}>([^<]+)</${name}>`, "g"))].map((match) => match[1]!);
const under = (path: string) => (path ? `${path.replace(/^\/|\/$/g, "")}/`.replace(/^\/$/, "") : "");

/** S3 and what speaks like it: `s3://bucket/folder?region=eu-west-1&endpoint=https://…` */
function s3(at: URL, env: Environment, send: Fetch): Storage {
  const region = at.searchParams.get("region") ?? env.AWS_REGION ?? "us-east-1";
  const endpoint = at.searchParams.get("endpoint") ?? env.AWS_ENDPOINT_URL_S3 ?? env.AWS_ENDPOINT_URL;
  const keys = awsKeysHere(env, region, send);
  const folder = under(at.pathname);
  const bucket = async () => {
    const { until: _, ...credentials } = await keys();
    return new Bun.S3Client({ ...credentials, region, bucket: at.hostname, ...(endpoint && { endpoint }) });
  };
  const named = async <T>(work: Promise<T>) =>
    work.catch((error: { code?: string; message?: string }) => {
      throw new Error(`s3://${at.hostname}: ${error.code ?? error.message}`);
    });
  return {
    put: async (name, path) => void (await named(Bun.write((await bucket()).file(folder + name), Bun.file(path)))),
    get: async (name, path) => void (await named(Bun.write(path, (await bucket()).file(folder + name)))),
    async names() {
      const found: string[] = [];
      let startAfter: string | undefined;
      do {
        const page = await named((await bucket()).list({ prefix: folder, ...(startAfter && { startAfter }) }));
        for (const { key } of page.contents ?? []) found.push(key.slice(folder.length));
        startAfter = page.isTruncated ? page.contents?.at(-1)?.key : undefined;
      } while (startAfter);
      return found;
    },
    remove: async (name) => named((await bucket()).delete(folder + name)),
  };
}

/** `gs://bucket/folder` */
function googleStorage(at: URL, env: Environment, send: Fetch): Storage {
  const base = env.GOOGLE_STORAGE_URL ?? "https://storage.googleapis.com";
  const bearer = gcpHere(env, send);
  const folder = under(at.pathname);
  const objects = `${base}/storage/v1/b/${at.hostname}/o`;
  const call = async <T>(url: string, read: (response: Response) => Promise<T>, init: RequestInit = {}) => {
    const headers = { ...init.headers, authorization: `Bearer ${(await bearer()).token}` };
    return ask("Google Cloud", () => send(url, { signal: soon(hour), ...init, headers }), read);
  };
  const one = (name: string) => `${objects}/${encodeURIComponent(folder + name)}`;
  return {
    put: (name, path) =>
      call(
        `${base}/upload/storage/v1/b/${at.hostname}/o?uploadType=media&name=${encodeURIComponent(folder + name)}`,
        async () => {},
        { method: "POST", body: Bun.file(path), headers: { "content-type": "application/octet-stream" } },
      ),
    get: (name, path) => call(`${one(name)}?alt=media`, async (response) => void (await Bun.write(path, response))),
    async names() {
      const found: string[] = [];
      let more = "";
      do {
        const search = new URLSearchParams({
          prefix: folder,
          fields: "items(name),nextPageToken",
          ...(more && { pageToken: more }),
        });
        type Page = { items?: { name: string }[]; nextPageToken?: string };
        const page = await call(`${objects}?${search}`, (response) => response.json() as Promise<Page>);
        found.push(...(page.items ?? []).map((item) => item.name.slice(folder.length)));
        more = page.nextPageToken ?? "";
      } while (more);
      return found;
    },
    remove: (name) => call(one(name), async () => {}, { method: "DELETE" }),
  };
}

/** `https://account.blob.core.windows.net/container/folder` */
function azureStorage(at: URL, env: Environment, send: Fetch): Storage {
  const bearer = azureHere(env, "https://storage.azure.com/", send);
  const [container = "", ...rest] = at.pathname.slice(1).split("/");
  const folder = under(rest.join("/"));
  const base = `${env.AZURE_STORAGE_URL ?? at.origin}/${container}`;
  const call = async <T>(url: string, read: (response: Response) => Promise<T>, init: RequestInit = {}) => {
    const headers = {
      ...init.headers,
      authorization: `Bearer ${(await bearer()).token}`,
      "x-ms-version": "2025-11-05",
    };
    return ask("Azure", () => send(url, { signal: soon(hour), ...init, headers }), read);
  };
  const one = (name: string) => `${base}/${encodeURI(folder + name)}`;
  return {
    put: (name, path) =>
      call(one(name), async () => {}, {
        method: "PUT",
        body: Bun.file(path),
        headers: { "x-ms-blob-type": "BlockBlob", "content-type": "application/octet-stream" },
      }),
    get: (name, path) => call(one(name), async (response) => void (await Bun.write(path, response))),
    async names() {
      const found: string[] = [];
      let marker = "";
      do {
        const search = new URLSearchParams({
          restype: "container",
          comp: "list",
          prefix: folder,
          ...(marker && { marker }),
        });
        const page = await call(`${base}?${search}`, text);
        found.push(...every(page, "Name").map((name) => name.slice(folder.length)));
        marker = every(page, "NextMarker")[0] ?? "";
      } while (marker);
      return found;
    },
    remove: (name) => call(one(name), async () => {}, { method: "DELETE" }),
  };
}

/** The storage an address names. Who may use it is found in the usual places: the environment, the cluster, the machine. */
export function storageAt(address: string, env: Environment, send: Fetch = fetch): Storage {
  const at = URL.canParse(address) ? new URL(address) : undefined;
  if (at?.protocol === "s3:") return s3(at, env, send);
  if (at?.protocol === "gs:") return googleStorage(at, env, send);
  if (
    at?.protocol === "https:" &&
    /\.blob\.(core\.windows\.net|core\.usgovcloudapi\.net|core\.chinacloudapi\.cn)$/.test(at.hostname)
  )
    return azureStorage(at, env, send);
  throw new Error(
    "Name a storage: s3://bucket/folder, gs://bucket/folder or https://account.blob.core.windows.net/container.",
  );
}
