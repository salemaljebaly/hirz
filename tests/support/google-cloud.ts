import { join } from "node:path";
import { scratch } from "./scratch";

type Kept = Record<string, any>;
/**
 * Stands in for the parts of Google Cloud that make a server, for the real
 * `gcloud`. What is made is kept under its address, is there when it is asked
 * for, and is gone when it was deleted. Every call is written down.
 */
export function googleCloud(address: () => string, hostname = "127.0.0.1") {
  const there = new Map<string, Kept>();
  const calls: string[] = [];
  const missing = () =>
    Response.json({ error: { code: 404, message: "not found", status: "NOT_FOUND" } }, { status: 404 });
  const server = Bun.serve({
    hostname,
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname
        .replace(/^\/(compute|storage)\/v1/, "")
        .replace(/^\/v1/, "")
        .replace("/projects/-/", "/projects/demo-project/");
      const self = `${url.origin}${url.pathname}`;
      const text = await request.text();
      const body: Kept = text ? JSON.parse(text) : {};
      calls.push(`${request.method} ${path}`);
      const done = (target: string) =>
        Response.json({
          name: "operation-1",
          kind: "compute#operation",
          operationType: request.method === "DELETE" ? "delete" : "insert",
          status: "DONE",
          done: true,
          progress: 100,
          ...Object.fromEntries(
            ["region", "zone"].flatMap((kind) => {
              const place = new RegExp(`^.*/${kind}s/[^/]+`).exec(target);
              return place ? [[kind, place[0]]] : [];
            }),
          ),
          targetLink: target,
          selfLink: `${target.replace(/\/(global|(?:regions|zones)\/[^/]+)\/.*/, "/$1")}/operations/operation-1`,
          response: {},
        });

      if (/\/operations\//.test(path) || path.includes("/services")) return done(self);
      if (/:(get|set)IamPolicy$|\/iam$/.test(path)) {
        const name = path.replace(/:\w+$|\/iam$/, "");
        const policy = there.get(`${name}#iam`) ?? { etag: "eA==", version: 1, bindings: [] };
        const next = body.policy ?? (request.method === "PUT" ? body : undefined);
        if (next) there.set(`${name}#iam`, next);
        return Response.json(next ?? policy);
      }
      // What the machine itself asks for: who it is, and the text in the secret.
      if (path.startsWith("/computeMetadata/"))
        return Response.json({ access_token: "of the machine", expires_in: 3600 });
      if (path.endsWith(":addVersion")) {
        there.set(`${path.slice(0, -11)}#text`, { payload: body.payload });
        return Response.json({ name: "1" });
      }
      if (path.endsWith("/versions/latest:access")) {
        const text = there.get(`${path.slice(0, -23)}#text`);
        return text ? Response.json(text) : missing();
      }
      if (path.includes("/projects/ubuntu-os-cloud/"))
        return Response.json({ name: "ubuntu", selfLink: self, family: path.split("/").at(-1) });
      if (path.endsWith("/stop")) {
        there.get(path.slice(0, -5))!.status = "TERMINATED";
        return done(self.slice(0, -5));
      }
      if (request.method === "DELETE") return there.delete(path) ? done(self) : missing();
      if (request.method === "POST") {
        const name = body.name ?? url.searchParams.get("secretId") ?? body.accountId;
        const [as, more] = path.endsWith("/serviceAccounts")
          ? [`${path}/${name}@${path.split("/")[2]}.iam.gserviceaccount.com`, {}]
          : [`${path}/${name}`, path.endsWith("/addresses") ? { address: address(), status: "RESERVED" } : {}];
        there.set(as, {
          ...body,
          ...body.serviceAccount,
          ...more,
          name,
          selfLink: `${self}/${name}`,
          status: "RUNNING",
        });
        return path.startsWith("/projects") && /\/(global|regions|zones)\//.test(path)
          ? done(`${self}/${name}`)
          : Response.json(there.get(as));
      }
      const found = there.get(path);
      return found ? Response.json(found) : missing();
    },
  });
  const folder = scratch("hirz-gcloud");
  const at = server.url.href;
  const overrides = {
    COMPUTE: "compute/v1/",
    STORAGE: "storage/v1/",
    IAM: "",
    SECRETMANAGER: "",
    SERVICEUSAGE: "",
  };
  const env: Record<string, string> = {
    PATH: process.env.PATH!,
    HOME: folder,
    CLOUDSDK_CONFIG: folder,
    CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: join(folder, "token"),
    CLOUDSDK_CORE_PROJECT: "demo-project",
    CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: "true",
    ...Object.fromEntries(
      Object.entries(overrides).map(([name, path]) => [`CLOUDSDK_API_ENDPOINT_OVERRIDES_${name}`, `${at}${path}`]),
    ),
  };
  return {
    url: server.url.origin,
    env,
    there,
    calls,
    ready: () => Bun.write(join(folder, "token"), "a token of the test"),
    stop: () => server.stop(true),
  };
}
