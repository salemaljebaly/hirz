import { ApiError, client } from "@hirz/contracts";
import { template } from "@hirz/formats";
import { CallFailed, decode, encode, type Method, type Out, serveCalls } from "@hirz/grpc";
import { machineToken } from "@hirz/machine";
import { parse } from "yaml";
import { z } from "zod";
import { agentName, readValues } from "./hirz";

const text = z.string().min(1);
const Attributes = z.object({
  server: z.url().optional(),
  machine: z.uuid(),
  audience: text.optional(),
  project: text,
  environment: text,
  path: z.string().startsWith("/").default("/"),
  /** YAML: a list of files, each with the name of a secret or a template. Without it every secret is a file. */
  objects: z.string().optional(),
  "csi.storage.k8s.io/serviceAccount.tokens": z.string().optional(),
});
const Objects = z.array(
  z
    .strictObject({ file: text, secret: text.optional(), template: text.optional() })
    .refine((one) => !one.secret !== !one.template, "Name either a secret or a template."),
);
const refuse = (message: string) => new CallFailed(message, 3);
const issue = (error: z.ZodError) => {
  const [first] = error.issues;
  return refuse(`${first!.path.join(".")}: ${first!.message}`);
};

/** What the storage driver asks for: the files of one pod, which it writes into the memory of that pod itself. */
export function mount(home: string, allowed: string[]): Method {
  return async (bytes) => {
    const fields = decode(bytes);
    const textOf = (number: number) =>
      Buffer.from((fields.find((field) => field.number === number)?.value ?? "") as Uint8Array).toString();
    const read = Attributes.safeParse(JSON.parse(textOf(1) || "{}"));
    if (!read.success) throw issue(read.error);
    const { machine, audience, project, environment, path, objects } = read.data;
    const server = (read.data.server ?? home).replace(/\/$/, "");
    if (server !== home && !allowed.includes(server)) throw refuse(`This provider does not talk to ${server}.`);
    const tokens = JSON.parse(read.data["csi.storage.k8s.io/serviceAccount.tokens"] ?? "{}") as Record<
      string,
      { token: string }
    >;
    // Kubernetes makes these for the pod. Any other identity than that of the pod is out of reach.
    const found = audience === undefined ? Object.values(tokens)[0] : tokens[audience];
    if (!found) throw refuse("The storage driver sent no token of the pod. Turn tokenRequests on for it.");
    let wanted: z.output<typeof Objects> | undefined;
    if (objects) {
      const list = Objects.safeParse(parse(objects));
      if (!list.success) throw issue(list.error);
      wanted = list.data;
    }
    const mode = Number(JSON.parse(textOf(4) || "null")) || 0o644;
    try {
      const token = machineToken({ way: "kubernetes", machine, makeToken: async () => found.token }, server);
      const call = client({ url: server, token: () => token(), agent: agentName });
      const { values, items, files: kept } = await readValues(call, { project, environment, path }, true);
      wanted ??= Object.keys(values).map((name) => ({ file: name, secret: name }));
      const versions: Out[] = [];
      const files: Out[] = [];
      for (const one of wanted) {
        const value = one.template ? template(one.template)(values) : values[one.secret!];
        if (value === undefined) throw refuse(`There is no secret ${one.secret}.`);
        const version = items.find(({ name }) => name === one.secret)?.version ?? 0;
        versions.push([
          1,
          [
            [1, one.file],
            [2, String(version)],
          ],
        ]);
        files.push([
          3,
          [
            [1, one.file],
            [2, mode],
            [3, one.secret && kept.has(one.secret) ? Buffer.from(value, "base64") : value],
          ],
        ]);
      }
      return encode([...versions, ...files]);
    } catch (error) {
      if (error instanceof CallFailed) throw error;
      if (error instanceof ApiError) throw new CallFailed(error.message, error.status === 0 ? 14 : 7);
      throw refuse((error as Error).message);
    }
  };
}
export const serveProvider = (options: { server: string; otherServers: string[]; socket: string; version: string }) =>
  serveCalls(options.socket, {
    "/v1alpha1.CSIDriverProvider/Version": async () =>
      encode([
        [1, "v1alpha1"],
        [2, "hirz"],
        [3, options.version],
      ]),
    "/v1alpha1.CSIDriverProvider/Mount": mount(options.server, options.otherServers),
  });
