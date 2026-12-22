import { stringify } from "yaml";
import { z } from "zod";
import { Mistake } from "./hirz";
import type { Metadata } from "./kubernetes";

const prefix = "hirz.dev/";
const flag = z.enum(["true", "false"]).transform((text) => text === "true");
/** What a pod asks for with its annotations. `inject` as a label is what brings it here. */
const Wish = z.strictObject({
  machine: z.uuid(),
  audience: z.string().min(1).optional(),
  project: z.string().min(1),
  environment: z.string().min(1),
  path: z.string().startsWith("/").default("/"),
  folder: z.string().startsWith("/").default("/hirz/secrets"),
  file: z
    .string()
    .regex(/^[-._\w]+$/)
    .optional(),
  format: z.enum(["env", "json", "yaml"]).default("env"),
  containers: z.string().optional(),
  mode: z
    .string()
    .regex(/^0?[0-7]{3}$/)
    .default("0444"),
  once: flag.default(false),
  /** `template.<file name>`: a template for a file of its own. */
  templates: z.record(z.string().regex(/^[-._\w]+$/), z.string()),
});
export type InjectOptions = { server: string; image: string; allowHttp?: boolean };
type Container = { name: string; volumeMounts?: object[]; [key: string]: unknown };
type Pod = {
  metadata: Metadata;
  spec: { containers: Container[]; initContainers?: Container[]; volumes?: object[]; serviceAccountName?: string };
};
export type Patch = { op: "add"; path: string; value: unknown }[];

const own = (names: Record<string, string> = {}) =>
  Object.entries(names).flatMap(([name, value]) =>
    name.startsWith(prefix) ? [[name.slice(prefix.length), value]] : [],
  );
/** The changes to a pod that bring its secrets into a volume in memory. */
export function inject(pod: Pod, { server, image, allowHttp }: InjectOptions): Patch {
  const { metadata, spec } = pod;
  if (metadata.labels?.[`${prefix}inject`] !== "true" || metadata.annotations?.[`${prefix}injected`]) return [];
  const templates: Record<string, string> = {};
  const wish: Record<string, unknown> = { templates };
  for (const [name, value] of own(metadata.annotations) as [string, string][])
    if (name.startsWith("template.")) templates[name.slice(9)] = value;
    else wish[name] = value;
  const read = Wish.safeParse(wish);
  if (!read.success) {
    const [issue] = read.error.issues;
    const at = issue!.path.length ? prefix + issue!.path.join(".").replace("templates", "template") : "the annotations";
    throw new Mistake(`${at}: ${issue!.message}`);
  }
  const { project, environment, path, folder, format, mode, machine, audience, containers, once } = read.data;
  const place = { project, environment, path, mode };
  const files = Object.entries(templates).map(([name, template]) => ({ to: `${folder}/${name}`, ...place, template }));
  const whole = read.data.file ?? (files.length ? undefined : `secrets.${format}`);
  if (whole) files.push({ to: `${folder}/${whole}`, ...place, format } as never);
  const chosen = containers?.split(/[\s,]+/).filter(Boolean);
  const missing = chosen?.find((name) => !spec.containers.some((one) => one.name === name));
  if (missing) throw new Mistake(`There is no container ${missing} in this pod.`);

  const names = { secrets: "hirz-secrets", identity: "hirz-identity", home: "hirz-home" };
  const mount = { name: names.secrets, mountPath: folder, readOnly: true };
  const agent = (name: string, more: string[], rest: object) => ({
    name,
    image,
    args: ["agent", "/hirz/identity/agent.yaml", ...more],
    env: [
      { name: "HIRZ_URL", value: server },
      { name: "HIRZ_SIGN_IN", value: "kubernetes" },
      { name: "HIRZ_MACHINE", value: machine },
      { name: "HIRZ_TOKEN_FILE", value: "/hirz/identity/token" },
      { name: "HOME", value: "/hirz/home" },
      ...(allowHttp ? [{ name: "HIRZ_ALLOW_HTTP", value: "1" }] : []),
    ],
    resources: { requests: { cpu: "10m", memory: "48Mi" }, limits: { memory: "192Mi" } },
    securityContext: {
      runAsUser: 65532,
      runAsGroup: 65532,
      runAsNonRoot: true,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ["ALL"] },
      seccompProfile: { type: "RuntimeDefault" },
    },
    volumeMounts: [
      { ...mount, readOnly: false },
      { name: names.identity, mountPath: "/hirz/identity", readOnly: true },
      { name: names.home, mountPath: "/hirz/home" },
    ],
    ...rest,
  });
  const memory = (sizeLimit: string) => ({ emptyDir: { medium: "Memory", sizeLimit } });
  const sources = [
    { serviceAccountToken: { path: "token", expirationSeconds: 600, ...(audience && { audience }) } },
    {
      downwardAPI: {
        items: [{ path: "agent.yaml", fieldRef: { fieldPath: `metadata.annotations['${prefix}injected']` } }],
      },
    },
  ];
  const withMount = (one: Container) =>
    chosen && !chosen.includes(one.name) ? one : { ...one, volumeMounts: [...(one.volumeMounts ?? []), mount] };
  return [
    {
      op: "add",
      path: "/metadata/annotations",
      value: { ...metadata.annotations, [`${prefix}injected`]: stringify({ files }) },
    },
    {
      op: "add",
      path: "/spec/volumes",
      value: [
        ...(spec.volumes ?? []),
        { name: names.secrets, ...memory("16Mi") },
        { name: names.home, ...memory("16Mi") },
        // Others in the pod than the agent never see this volume. It holds no secret itself.
        { name: names.identity, projected: { defaultMode: 0o444, sources } },
      ],
    },
    {
      op: "add",
      path: "/spec/initContainers",
      value: [
        // The files are there before anything else of the pod starts.
        agent("hirz-start", ["--once"], {}),
        // A container that the cluster starts before the others and ends after them, so a Job can still end.
        ...(once ? [] : [agent("hirz-agent", [], { restartPolicy: "Always" })]),
        ...(spec.initContainers ?? []).map(withMount),
      ],
    },
    { op: "add", path: "/spec/containers", value: spec.containers.map(withMount) },
  ];
}

type Review = { request: { uid: string; object: Pod; namespace?: string } };
/** The answer to the question of the cluster. A pod that asks for something wrong is refused with the reason. */
export function review(body: Review, options: InjectOptions) {
  const { uid, object } = body.request;
  const answer = (more: object) => ({
    apiVersion: "admission.k8s.io/v1",
    kind: "AdmissionReview",
    response: { uid, ...more },
  });
  try {
    const patch = inject(object, options);
    if (!patch.length) return answer({ allowed: true });
    return answer({
      allowed: true,
      patchType: "JSONPatch",
      patch: Buffer.from(JSON.stringify(patch)).toString("base64"),
    });
  } catch (error) {
    if (!(error instanceof Mistake)) throw error;
    return answer({ allowed: false, status: { code: 422, message: `Hirz: ${error.message}` } });
  }
}
