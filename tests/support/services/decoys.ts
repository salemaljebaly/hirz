import { answers } from "./stand-in";

const xml = (code: string, status = 400) =>
  new Response(`<ErrorResponse><Error><Code>${code}</Code></Error></ErrorResponse>`, { status });
type Event = { id: string; name: string; source: string; at: number; key: string; address: string; client: string };

/** AWS as far as a decoy goes: users with their policies and keys, and a log in each region that comes late. */
export function awsWithLog() {
  const users = new Map<string, { policies: string[]; keys: Map<string, string> }>();
  const last = new Map<string, { at: number; region: string; service: string }>();
  const log: Record<string, Event[]> = {};
  const state = { users, mayReadLog: true, failAt: "" };
  const actions: Record<string, (given: URLSearchParams) => string | Response> = {
    CreateUser(given) {
      users.set(given.get("UserName")!, { policies: [], keys: new Map() });
      return "<R/>";
    },
    PutUserPolicy(given) {
      users.get(given.get("UserName")!)!.policies.push(given.get("PolicyDocument")!);
      return "<R/>";
    },
    CreateAccessKey(given) {
      const [id, secret] = [
        `AKIA${crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`,
        crypto.randomUUID() + crypto.randomUUID().slice(0, 4),
      ];
      users.get(given.get("UserName")!)!.keys.set(id, secret);
      return `<R><AccessKeyId>${id}</AccessKeyId><SecretAccessKey>${secret}</SecretAccessKey></R>`;
    },
    ListAccessKeys(given) {
      const user = users.get(given.get("UserName")!);
      if (!user) return xml("NoSuchEntity", 404);
      return `<R>${[...user.keys.keys()].map((id) => `<member><AccessKeyId>${id}</AccessKeyId></member>`).join("")}</R>`;
    },
    DeleteAccessKey(given) {
      return users.get(given.get("UserName")!)?.keys.delete(given.get("AccessKeyId")!)
        ? "<R/>"
        : xml("NoSuchEntity", 404);
    },
    DeleteUserPolicy(given) {
      const user = users.get(given.get("UserName")!);
      if (!user?.policies.length) return xml("NoSuchEntity", 404);
      user.policies = [];
      return "<R/>";
    },
    DeleteUser(given) {
      const user = users.get(given.get("UserName")!);
      if (!user) return xml("NoSuchEntity", 404);
      if (user.keys.size || user.policies.length) return xml("DeleteConflict", 409);
      users.delete(given.get("UserName")!);
      return "<R/>";
    },
    GetAccessKeyLastUsed(given) {
      const used = last.get(given.get("AccessKeyId")!);
      return used
        ? `<R><Region>${used.region}</Region><ServiceName>${used.service}</ServiceName><LastUsedDate>${new Date(used.at).toISOString()}</LastUsedDate></R>`
        : "<R><Region>N/A</Region><ServiceName>N/A</ServiceName></R>";
    },
  };
  const trail = (region: string) =>
    answers({
      "POST /": ({ request, body }) => {
        if (!request.headers.get("x-amz-target")?.endsWith("CloudTrail_20131101.LookupEvents")) return 400;
        if (!state.mayReadLog) return Response.json({ __type: "AccessDeniedException" }, { status: 400 });
        const [{ AttributeKey, AttributeValue }] = body.LookupAttributes;
        if (AttributeKey !== "AccessKeyId") return 400;
        const found = (log[region] ?? []).filter(
          (one) => one.key === AttributeValue && one.at / 1000 >= body.StartTime,
        );
        const from = Number(body.NextToken ?? 0);
        return {
          Events: found.slice(from, from + body.MaxResults).map(({ id, name, source, at, address, client }) => ({
            EventId: id,
            EventName: name,
            EventSource: source,
            EventTime: at / 1000,
            CloudTrailEvent: JSON.stringify({ sourceIPAddress: address, userAgent: client, errorCode: "AccessDenied" }),
          })),
          ...(found.length > from + body.MaxResults && { NextToken: String(from + body.MaxResults) }),
        };
      },
    });
  return {
    ...state,
    state,
    connection: ["aws", { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", region: "eu-west-1" }] as [
      "aws",
      Record<string, unknown>,
    ],
    isWrite: (_: Request, body: string) => /Action=(Create|Put|Delete)/.test(body),
    routes: {
      "sts.eu-west-1.amazonaws.com": answers({ "POST /": () => "<R><Arn>arn:aws:iam::1:user/ada</Arn></R>" }),
      "iam.amazonaws.com": answers({
        "POST /": ({ text }) => {
          const given = new URLSearchParams(text);
          const action = given.get("Action")!;
          return state.failAt === action ? xml("LimitExceeded", 409) : actions[action]!(given);
        },
      }),
      "cloudtrail.eu-west-1.amazonaws.com": trail("eu-west-1"),
      "cloudtrail.us-east-1.amazonaws.com": trail("us-east-1"),
      "cloudtrail.ap-south-1.amazonaws.com": trail("ap-south-1"),
    },
    /** Somebody tries it. AWS knows the time at once, and writes its log when it likes. */
    use(key: string, region: string, address: string, at = Date.now()) {
      last.set(key, { at, region, service: "s3" });
      const event = {
        ...{ id: crypto.randomUUID(), name: "ListBuckets", source: "s3.amazonaws.com" },
        ...{ at, key, address, client: "aws-cli/2.31" },
      };
      return () => {
        log[region] ??= [];
        log[region].push(event);
      };
    },
  };
}

/** The part of OpenAI that belongs to whoever runs an organisation. */
export function openaiProjects() {
  type Project = { id: string; name: string; models?: object; archived?: true; keys: Map<string, Key> };
  type Key = { account: string; value: string; last: number | null };
  const projects = new Map<string, Project>([
    ["proj_real", { id: "proj_real", name: "Internal tools", keys: new Map() }],
  ]);
  const state = { refuseModels: false };
  const at = "/v1/organization/projects";
  const bearer = (request: Request) => request.headers.get("authorization")?.slice(7);
  const live = () => [...projects.values()].filter((one) => !one.archived);
  return {
    state,
    live,
    connection: ["openai-admin", { key: "sk-admin-1" }] as ["openai-admin", Record<string, unknown>],
    /** Asks a model something, and OpenAI says no but remembers when. */
    use(value: string, when: number) {
      for (const project of live())
        for (const key of project.keys.values()) if (key.value === value) key.last = Math.floor(when / 1000);
    },
    routes: {
      "api.openai.com": answers(
        {
          [`GET ${at}`]: () => ({ data: live().map(({ id, name }) => ({ id, name })), has_more: false }),
          [`POST ${at}`]: ({ body }) => {
            const id = `proj_${crypto.randomUUID().slice(0, 8)}`;
            projects.set(id, { id, name: body.name, keys: new Map() });
            return { id, name: body.name };
          },
          [`POST ${at}/{id}/model_permissions`]: ({ params, body }) => {
            if (state.refuseModels) return 403;
            projects.get(params.id!)!.models = body;
            return body;
          },
          [`GET ${at}/{id}/service_accounts`]: ({ params }) => ({
            data: [...projects.get(params.id!)!.keys.values()].map(({ account }) => ({ id: account })),
            has_more: false,
          }),
          [`POST ${at}/{id}/service_accounts`]: ({ params, body }) => {
            const [id, account] = [`key_${crypto.randomUUID()}`, `user-${crypto.randomUUID()}`];
            const value = `sk-svcacct-${crypto.randomUUID()}`;
            projects.get(params.id!)!.keys.set(id, { account, value, last: null });
            return { id: account, name: body.name, api_key: { id, value } };
          },
          [`GET ${at}/{id}/api_keys/{key}`]: ({ params }) => {
            const key = projects.get(params.id!)?.keys.get(params.key!);
            return key ? { id: params.key, last_used_at: key.last } : 404;
          },
          [`DELETE ${at}/{id}/service_accounts/{account}`]: ({ params }) => {
            const { keys } = projects.get(params.id!)!;
            for (const [id, { account }] of keys) if (account === params.account) return keys.delete(id) ? {} : 404;
            return 404;
          },
          [`POST ${at}/{id}/archive`]: ({ params }) => {
            projects.get(params.id!)!.archived = true;
            return {};
          },
        },
        { allowed: (request) => bearer(request) === "sk-admin-1" },
      ),
    },
  };
}
