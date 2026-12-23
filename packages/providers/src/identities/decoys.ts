import type { DecoyKind, DecoySettings } from "@hirz/contracts";
import { xmlField } from "../aws";
import type { Handle } from "../credentials";
import { orNone, ProviderError, part } from "../http";
import type { AwsService } from "../services/aws";
import type { Service } from "../sync";
import { every, iamOf, noEntity } from "./aws";
import type { OpenAi } from "./openai";

export type DecoyUse = { id: string; at: Date; address: string | null; client: string | null; what: string | null };
export type Decoy = {
  /** Makes something that opens nothing. */
  make(name: string): Promise<{ fields: Record<string, string>; handle: Handle }>;
  /** Takes it away, also when only a part of it was made. */
  remove(handle: Handle): Promise<unknown>;
  /** Who used it since then, as far as the service tells. The same use always has the same id. */
  uses(handle: Handle, since: Date): Promise<{ uses: DecoyUse[]; problem?: string }>;
};
type Planting<S extends Service, K extends DecoyKind> = (service: S, settings: DecoySettings<K>) => Decoy;

/** Whatever this user is given later by mistake, this wins. */
const nothing = JSON.stringify({
  Version: "2012-10-17",
  Statement: [{ Effect: "Deny", Action: "*", Resource: "*" }],
});
type Trail = { EventId: string; EventName: string; EventSource: string; EventTime: number; CloudTrailEvent?: string };
/** How long the log of AWS takes at most. After that a use is told without its address. */
const trailTakes = 20 * 60_000;
const awsDecoy: Planting<AwsService, "aws-iam"> = (service) => {
  const iam = iamOf(service);
  return {
    async make(user) {
      await iam("CreateUser", { UserName: user });
      await iam("PutUserPolicy", { UserName: user, PolicyName: "nothing", PolicyDocument: nothing });
      const xml = await iam("CreateAccessKey", { UserName: user });
      const accessKeyId = xmlField(xml, "AccessKeyId")!;
      return {
        fields: { accessKeyId, secretAccessKey: xmlField(xml, "SecretAccessKey")! },
        handle: { user, accessKeyId },
      };
    },
    async remove({ user }) {
      const own = { UserName: String(user) };
      const keys = every((await iam("ListAccessKeys", own).catch(noEntity)) ?? "", "AccessKeyId");
      for (const AccessKeyId of keys) await iam("DeleteAccessKey", { ...own, AccessKeyId }).catch(noEntity);
      await iam("DeleteUserPolicy", { ...own, PolicyName: "nothing" }).catch(noEntity);
      await iam("DeleteUser", own).catch(noEntity);
    },
    async uses({ accessKeyId }, since) {
      const xml = await iam("GetAccessKeyLastUsed", { AccessKeyId: String(accessKeyId) });
      const last = Date.parse(xmlField(xml, "LastUsedDate") ?? "");
      const [region, what] = [xmlField(xml, "Region"), xmlField(xml, "ServiceName")];
      const uses: DecoyUse[] = [];
      let problem: string | undefined;
      // Each region has a log of its own. Services without a region write into that of us-east-1.
      const regions = new Set([service.region, "us-east-1", ...(region && /^[a-z]+-/.test(region) ? [region] : [])]);
      for (const one of regions)
        try {
          uses.push(...(await trailOf(service, one, String(accessKeyId), since)));
        } catch (error) {
          if (!(error instanceof ProviderError && error.denied)) throw error;
          problem = "AWS does not let this connection read its log. Allow cloudtrail:LookupEvents to see addresses.";
        }
      // The log may still be on its way. Without one there is nothing to wait for.
      const alone = last > since.getTime() && !uses.some(({ at }) => at.getTime() >= last - 60_000);
      if (alone && (problem || Date.now() - last > trailTakes))
        uses.push({
          id: `last:${last}`,
          at: new Date(last),
          address: null,
          client: null,
          what: what && what !== "N/A" ? what : null,
        });
      return { uses, ...(problem && { problem }) };
    },
  };
};
async function trailOf(service: AwsService, region: string, key: string, since: Date): Promise<DecoyUse[]> {
  const trail = service.service("cloudtrail", region);
  const found: DecoyUse[] = [];
  let next: string | undefined;
  // Whoever tries it a thousand times is found all the same.
  for (let i = 0; i < 4; i++) {
    const { Events = [], NextToken } = await trail.json<{ Events?: Trail[]; NextToken?: string }>(
      "com.amazonaws.cloudtrail.v20131101.CloudTrail_20131101.LookupEvents",
      {
        LookupAttributes: [{ AttributeKey: "AccessKeyId", AttributeValue: key }],
        StartTime: Math.floor(since.getTime() / 1000),
        MaxResults: 50,
        ...(next && { NextToken: next }),
      },
    );
    for (const { EventId, EventName, EventSource, EventTime, CloudTrailEvent } of Events) {
      const { sourceIPAddress, userAgent } = JSON.parse(CloudTrailEvent ?? "{}");
      found.push({
        id: EventId,
        at: new Date(EventTime * 1000),
        address: sourceIPAddress ?? null,
        client: userAgent ?? null,
        what: `${EventSource.replace(".amazonaws.com", "")}: ${EventName}`,
      });
    }
    next = NextToken;
    if (!next) break;
  }
  return found;
}

const openaiDecoy: Planting<OpenAi, "openai"> = ({ api, all }) => {
  const at = (project: unknown) => `/organization/projects/${part(String(project))}`;
  return {
    async make(name) {
      const { id: project } = await api<{ id: string }>("POST", "/organization/projects", { name });
      // A list of allowed models with nothing in it.
      await api("POST", `${at(project)}/model_permissions`, { mode: "allow_list", model_ids: [] });
      const { id: account, api_key } = await api("POST", `${at(project)}/service_accounts`, { name: "default" });
      return { fields: { apiKey: api_key.value }, handle: { project, account, key: api_key.id } };
    },
    async remove({ project, account, name }) {
      // When the answer never came there is only the name.
      const found = project
        ? [String(project)]
        : (await all<{ id: string; name: string }>("/projects")).filter((one) => one.name === name).map(({ id }) => id);
      for (const one of found) {
        const accounts = account
          ? [String(account)]
          : (await all(`/projects/${part(one)}/service_accounts`)).map(({ id }) => id);
        for (const id of accounts) await orNone(api("DELETE", `${at(one)}/service_accounts/${part(id)}`));
        await orNone(api("POST", `${at(one)}/archive`));
      }
    },
    async uses({ project, key }, since) {
      const { last_used_at: last } = await api("GET", `${at(project)}/api_keys/${part(String(key))}`);
      if (!last || last * 1000 <= since.getTime()) return { uses: [] };
      const use = { id: `last:${last}`, at: new Date(last * 1000), address: null, client: null, what: null };
      return { uses: [use] };
    },
  };
};
export const plantings: { [K in DecoyKind]: Planting<any, K> } = { "aws-iam": awsDecoy, openai: openaiDecoy };
