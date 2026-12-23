import { inOrganization } from "@hirz/db";
import {
  date,
  decode,
  encode,
  enumeration,
  Fields,
  type Item,
  integer,
  KmipError,
  type Operation,
  operations,
  type Reason,
  reasons,
  structure,
  tags,
  text,
  types,
  type Version,
  versions,
} from "@hirz/kmip";
import { needNetwork, needOpen } from "../../core/access";
import { asSystem } from "../../core/as-system";
import { record } from "../../core/audit";
import type { Services } from "../../core/context";
import { Refusal } from "../../core/errors";
import type { Uses } from "../keys/engine";
import { type Client, general, handlers, writeVersion } from "./operations";

type Caller = { services: Services; uses: Uses; client: Client; ip: string };
const names = new Map(Object.entries(operations).map(([name, number]) => [number as number, name as Operation]));
const mostItems = 100;
const stop = 2;
const goOn = 1;

const failed = (reason: Reason, message: string) => [
  enumeration("resultStatus", 1),
  enumeration("resultReason", reasons[reason]),
  text("resultMessage", message),
];
const message = (version: Version, items: Item[], ...header: (Item | false)[]) =>
  encode(
    structure(
      "responseMessage",
      structure(
        "responseHeader",
        writeVersion(version),
        date("timeStamp", new Date()),
        ...header,
        integer("batchCount", items.length),
      ),
      ...items,
    ),
  );
/** For what went wrong before anybody knew what was asked. */
export const refusal = (error: KmipError, version = versions.at(-1)!) =>
  message(version, [structure("batchItem", ...failed(error.reason, error.message))]);

/** What a person would be told, in the words of the protocol. */
function reasonOf(error: unknown): KmipError | undefined {
  if (error instanceof KmipError) return error;
  if (error instanceof Refusal) return new KmipError("permissionDenied", error.message);
}

/** One request with everything in it, and what we say to each part. */
export async function answer(caller: Caller, request: Buffer): Promise<Buffer> {
  let version = versions.at(-1)!;
  try {
    const all = new Fields(decode(request));
    const header = all.in("requestHeader");
    const said = header.in("protocolVersion");
    const [major, minor] = (["protocolVersionMajor", "protocolVersionMinor"] as const).map((tag) =>
      said.need(said.integer(tag), tag),
    );
    const spoken = versions.find((one) => one.major === major && one.minor === minor);
    version = spoken ?? versions.find((one) => one.major === major) ?? versions[0]!;
    if (!spoken)
      throw new KmipError("invalidMessage", `KMIP ${major}.${minor} is not spoken here. 1.0 to 1.4, 2.0 and 2.1 are.`);
    const items = all.all("batchItem").map((one) => new Fields(one));
    if (!items.length || items.length !== header.integer("batchCount"))
      throw new KmipError("invalidMessage", "The message does not hold as many parts as it says.");
    if (items.length > mostItems) throw new KmipError("invalidMessage", `Send ${mostItems} parts at most.`);
    const option = header.enumeration("batchErrorContinuationOption") ?? stop;
    if (option !== stop && option !== goOn)
      throw new KmipError("featureNotSupported", "What was done is not undone when a later part fails.");

    const answers: Item[] = [];
    let placeholder: string | undefined;
    for (const item of items) {
      const number = item.enumeration("operation");
      const [id] = item.all("uniqueBatchItemId");
      const said = number !== undefined && enumeration("operation", number);
      try {
        const extension = item.in("messageExtension");
        if (extension.boolean("criticalityIndicator"))
          throw new KmipError("featureNotSupported", "This part needs an extension that is not here.");
        const name = names.get(number ?? 0);
        if (!name)
          throw new KmipError("operationNotSupported", "This operation is not here. Query says which ones are.");
        const done = await run(caller, name, { version, payload: item.in("requestPayload"), placeholder });
        placeholder = done.placeholder ?? placeholder;
        const payload = structure("responsePayload", ...done.items);
        answers.push(structure("batchItem", said, id, enumeration("resultStatus", 0), payload));
      } catch (error) {
        const known = reasonOf(error);
        if (!known) caller.services.log.error("A KMIP request failed", { client: caller.client.id, error });
        const { reason, message } = known ?? {
          reason: "generalFailure" as const,
          message: "Something went wrong here.",
        };
        answers.push(structure("batchItem", said, id, ...failed(reason, message)));
        if (option === stop) break;
      }
    }
    const [correlation] = header.all("clientCorrelationValue");
    const whole = message(
      version,
      answers,
      correlation?.type === types.text && { ...correlation, tag: tags.clientCorrelationValue },
    );
    const most = header.integer("maximumResponseSize");
    if (most !== undefined && whole.length > most)
      return refusal(new KmipError("responseTooLarge", "The answer is longer than you wanted."), version);
    return whole;
  } catch (error) {
    if (error instanceof KmipError) return refusal(error, version);
    throw error;
  }
}

async function run(
  { services, uses, client, ip }: Caller,
  name: Operation,
  asked: { version: Version; payload: Fields; placeholder: string | undefined },
) {
  const open = general[name];
  if (open) return { items: open(asked), placeholder: undefined };
  const handler = handlers[name]!;
  const { orgId, projectId } = client;
  const agent = `KMIP ${asked.version.major}.${asked.version.minor}`;
  const who = {
    id: client.id,
    name: client.name,
    ip,
    client: agent,
    ...(handler.action && { action: handler.action }),
  };
  services.usage.add(orgId);
  let target: string | undefined;
  try {
    const done = await asSystem(services, { orgId, projectId }, who, async (ctx) => {
      needOpen(ctx.org);
      needNetwork(ctx.org, ip);
      const { note } = ctx;
      ctx.note = (notes) => {
        target = notes.target ?? target;
        note(notes);
      };
      return handler.run(ctx, { ...asked, uses, client });
    });
    if (!done) throw new KmipError("permissionDenied", "The project of these keys is not there any more.");
    return done;
  } catch (error) {
    const known = reasonOf(error);
    if (handler.action && known?.reason !== "missingData")
      await inOrganization(services.app, orgId, (tx) =>
        record(tx, {
          ...{ orgId, projectId, target, ip, client: agent },
          actor: {
            ...{ kind: "machine", id: client.id, name: client.name, email: null, secondFactor: null, limits: null },
            principal: { kind: "machine", id: client.id },
          },
          action: handler.action!,
          outcome: known ? "refused" : "failed",
          requestId: crypto.randomUUID(),
          details: known ? { reason: known.message } : {},
        }),
      ).catch((failure) => services.log.error("A refusal could not be written to the audit log", { error: failure }));
    throw error;
  }
}
