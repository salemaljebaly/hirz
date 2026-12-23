import { environment } from "@hirz/config";
import { isOpen } from "@hirz/contracts";
import { z } from "zod";
import { version } from "../../../package.json";
import { ownCertificate } from "./certificate";
import { controller } from "./controller";
import { serveProvider } from "./csi";
import { review } from "./inject";
import { kubernetes } from "./kubernetes";

const list = z
  .string()
  .default("")
  .transform((text) => text.split(/[\s,]+/).filter(Boolean));
const allowed = environment().HIRZ_ALLOW_HTTP === "1";
const address = z
  .url()
  .refine(
    (url) => allowed || !isOpen(url),
    "This is not encrypted. Use https, or set allowHttp on a network you trust.",
  )
  .transform((url) => url.replace(/\/$/, ""));
const Settings = z.object({
  HIRZ_URL: address,
  HIRZ_OTHER_SERVERS: list.pipe(z.array(address)),
  HIRZ_NAMESPACES: list,
  HIRZ_EVERY: z.coerce.number().int().min(5).default(60),
  /** The image of the command line, for the pods that ask for their secrets as files. Without it none are changed. */
  HIRZ_AGENT_IMAGE: z.string().optional(),
  HIRZ_SERVICE: z.string().default("hirz-operator"),
  HIRZ_HOOK: z.string().default("hirz-operator"),
  POD_NAMESPACE: z.string().default("hirz"),
  HIRZ_SOCKET: z.string().default("/provider/hirz.sock"),
  HIRZ_VERSION: z.string().default(version),
});
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);

const read = Settings.safeParse(environment());
if (!read.success) {
  console.error(read.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n"));
  process.exit(1);
}
const settings = read.data;
const ending = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => ending.abort());
const both = { server: settings.HIRZ_URL, otherServers: settings.HIRZ_OTHER_SERVERS };

if (process.argv[2] === "csi") {
  const server = await serveProvider({ ...both, socket: settings.HIRZ_SOCKET, version: settings.HIRZ_VERSION });
  log(`The provider answers at ${settings.HIRZ_SOCKET}.`);
  ending.signal.addEventListener("abort", () => {
    server.close();
    process.exit(0);
  });
} else {
  const cluster = kubernetes(environment());
  Bun.serve({ port: 8080, fetch: () => new Response("ok") });
  const { HIRZ_AGENT_IMAGE: image } = settings;
  if (image) {
    const at = { namespace: settings.POD_NAMESPACE, service: settings.HIRZ_SERVICE, hook: settings.HIRZ_HOOK };
    const answers = async (request: Request) => {
      if (request.method !== "POST") return new Response("ok");
      const body = (await request.json()) as Parameters<typeof review>[0];
      return Response.json(review(body, { server: settings.HIRZ_URL, image, allowHttp: allowed }));
    };
    const tls = await ownCertificate(cluster, at);
    const hook = Bun.serve({ port: 8443, tls, maxRequestBodySize: 8 * 1024 * 1024, fetch: answers });
    // The certificate is made anew long before it ends.
    const again = async () => hook.reload({ tls: await ownCertificate(cluster, at), fetch: answers } as never);
    setInterval(() => void again().catch((error) => log(error.message)), 12 * 3_600_000).unref();
    log("Pods can ask for their secrets as files.");
  }
  await controller(
    cluster,
    { ...both, namespaces: settings.HIRZ_NAMESPACES, every: settings.HIRZ_EVERY, log },
    ending.signal,
  );
  process.exit(0);
}
