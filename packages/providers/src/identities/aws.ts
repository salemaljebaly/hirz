import { keysOfXml, xmlField } from "../aws";
import { issuing, rotating } from "../credentials";
import { ProviderError } from "../http";
import type { AwsService } from "../services/aws";
import { named } from "../sync";

const version = "2010-05-08";
export const iamOf = (service: AwsService) => {
  const api = service.service("iam", /^us-gov-/.test(service.region) ? "us-gov-west-1" : "us-east-1");
  return (action: string, fields: Record<string, string>) => api.form(action, version, fields);
};
export const every = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))].map(([, value]) => value!);
/** Lists in forms are written `Name.member.1`. */
const members = (name: string, values: string[]) =>
  Object.fromEntries(values.map((value, i) => [`${name}.member.${i + 1}`, value]));
const orGone =
  (...codes: string[]) =>
  (error: unknown) => {
    if (!(error instanceof ProviderError && codes.includes(error.code))) throw error;
  };
export const noEntity = orGone("NoSuchEntity");

export const awsIamDynamic = issuing<AwsService, "aws-iam">("aws-iam", {
  issuer(service, settings) {
    const iam = iamOf(service);
    if (settings.gives === "session")
      return {
        async issue({ name, until }) {
          const seconds = Math.min(43_200, Math.max(900, Math.ceil((until.getTime() - Date.now()) / 1000)));
          const answer = keysOfXml(
            await service.service("sts").form("AssumeRole", "2011-06-15", {
              RoleArn: settings.role!,
              RoleSessionName: name,
              DurationSeconds: String(seconds),
              ...Object.fromEntries(settings.policies.map((arn, i) => [`PolicyArns.member.${i + 1}.arn`, arn])),
              ...(settings.policy && { Policy: settings.policy }),
            }),
          );
          const { accessKeyId, secretAccessKey, sessionToken = "" } = answer;
          return { fields: { accessKeyId, secretAccessKey, sessionToken }, until: new Date(answer.until) };
        },
        remove: async () => false,
      };
    return {
      async issue({ name }) {
        const user = { UserName: name };
        await iam("CreateUser", {
          ...user,
          Path: settings.path,
          ...(settings.boundary && { PermissionsBoundary: settings.boundary }),
          "Tags.member.1.Key": "made-by",
          "Tags.member.1.Value": "hirz",
        });
        for (const PolicyArn of settings.policies) await iam("AttachUserPolicy", { ...user, PolicyArn });
        if (settings.policy)
          await iam("PutUserPolicy", { ...user, PolicyName: "hirz", PolicyDocument: settings.policy });
        for (const GroupName of settings.groups) await iam("AddUserToGroup", { ...user, GroupName });
        const xml = await iam("CreateAccessKey", user);
        return {
          fields: { accessKeyId: xmlField(xml, "AccessKeyId")!, secretAccessKey: xmlField(xml, "SecretAccessKey")! },
        };
      },
      // AWS deletes a user only when nothing hangs on it.
      async remove({ name }) {
        const user = { UserName: name };
        const each = async (list: string, tag: string, action: string, field: string) => {
          const found = every((await iam(list, user).catch(noEntity)) ?? "", tag);
          for (const one of found) await iam(action, { ...user, [field]: one }).catch(noEntity);
        };
        // The key first: it is what works.
        await each("ListAccessKeys", "AccessKeyId", "DeleteAccessKey", "AccessKeyId");
        await each("ListAttachedUserPolicies", "PolicyArn", "DetachUserPolicy", "PolicyArn");
        await each("ListUserPolicies", "member", "DeleteUserPolicy", "PolicyName");
        await each("ListGroupsForUser", "GroupName", "RemoveUserFromGroup", "GroupName");
        await iam("DeleteUser", user).catch(noEntity);
      },
    };
  },
  choices: {
    policies: async (service) => {
      const xml = await iamOf(service)("ListPolicies", { Scope: "Local", MaxItems: "1000" });
      const names = every(xml, "PolicyName");
      return every(xml, "Arn").map((value, i) => ({ value, label: names[i] ?? value }));
    },
  },
});

/** Caches change a group only while it is at rest, which takes them seconds or minutes. */
async function atRest(what: string, look: () => Promise<string>) {
  for (let i = 0; i < 60; i++) {
    if ((await look()).toLowerCase() === "active") return;
    await Bun.sleep(i < 5 ? 1000 : 2000);
  }
  throw new ProviderError("AWS", 503, "busy", `${what} at AWS is still changing. Try again in some minutes.`);
}
export const elasticacheDynamic = issuing<AwsService, "aws-elasticache">("aws-elasticache", {
  naming: { dash: true },
  issuer(service, { region, group, rule, engine }) {
    const api = service.service("elasticache", region ?? service.region);
    const call = (action: string, fields: Record<string, string>) => api.form(action, "2015-02-02", fields);
    const rest = () =>
      atRest("The user group", async () => {
        const xml = await call("DescribeUserGroups", { UserGroupId: group });
        return /<\/UserIds>[\s\S]*?<Status>(\w+)</.exec(xml)?.[1] ?? xmlField(xml, "Status") ?? "";
      });
    return {
      async issue({ name, password }) {
        await rest();
        await call("CreateUser", {
          UserId: name,
          UserName: name,
          Engine: engine,
          AccessString: rule,
          ...members("Passwords", [password]),
        });
        await call("ModifyUserGroup", { UserGroupId: group, ...members("UserIdsToAdd", [name]) });
        await rest();
        return { fields: { username: name, password } };
      },
      // It leaves its groups by itself.
      remove: ({ name }) => call("DeleteUser", { UserId: name }).catch(orGone("UserNotFound", "UserNotFoundFault")),
    };
  },
  choices: {
    group: async (service, { region }) => {
      const api = service.service("elasticache", region ?? service.region);
      return named(every(await api.form("DescribeUserGroups", "2015-02-02", {}), "UserGroupId"));
    },
  },
});
export const memorydbDynamic = issuing<AwsService, "aws-memorydb">("aws-memorydb", {
  naming: { dash: true },
  issuer(service, { region, acl, rule }) {
    const api = service.service("memorydb", region ?? service.region);
    const call = <T = any>(action: string, body: object) => api.json<T>(`AmazonMemoryDB.${action}`, body);
    const rest = () =>
      atRest("The access list", async () => (await call("DescribeACLs", { ACLName: acl })).ACLs?.[0]?.Status ?? "");
    return {
      async issue({ name, password }) {
        await rest();
        await call("CreateUser", {
          UserName: name,
          AccessString: rule,
          AuthenticationMode: { Type: "password", Passwords: [password] },
        });
        await call("UpdateACL", { ACLName: acl, UserNamesToAdd: [name] });
        await rest();
        return { fields: { username: name, password } };
      },
      remove: ({ name }) => call("DeleteUser", { UserName: name }).catch(orGone("UserNotFoundFault")),
    };
  },
  choices: {
    acl: async (service, { region }) => {
      const api = service.service("memorydb", region ?? service.region);
      const { ACLs = [] } = await api.json<{ ACLs?: { Name: string }[] }>("AmazonMemoryDB.DescribeACLs", {});
      return named(ACLs.map(({ Name }) => Name));
    },
  },
});

export const awsKeyRotation = rotating<AwsService, "aws-iam-user-secret">("aws-iam-user-secret", {
  rotor(service, { user }) {
    const iam = iamOf(service);
    const all = async () => every(await iam("ListAccessKeys", { UserName: user }), "AccessKeyId");
    return {
      how: "keys",
      all,
      find: async (_, before) => (await all()).filter((id) => !before.includes(id)).map((id) => ({ id })),
      async make() {
        const xml = await iam("CreateAccessKey", { UserName: user });
        const accessKeyId = xmlField(xml, "AccessKeyId")!;
        return {
          fields: { accessKeyId, secretAccessKey: xmlField(xml, "SecretAccessKey")! },
          handle: { id: accessKeyId },
        };
      },
      /** A new key is known everywhere after some seconds. */
      async check({ accessKeyId = "", secretAccessKey = "" }) {
        const { region } = service;
        const me = service.with({ accessKeyId, secretAccessKey });
        for (let i = 0; ; i++)
          try {
            return await me("sts", region).form("GetCallerIdentity", "2011-06-15", {});
          } catch (error) {
            if (i === 15 || !(error instanceof ProviderError && error.denied)) throw error;
            await Bun.sleep(2000);
          }
      },
      remove: ({ id }) => iam("DeleteAccessKey", { UserName: user, AccessKeyId: String(id) }).catch(noEntity),
    };
  },
  choices: {
    user: async (service) => named(every(await iamOf(service)("ListUsers", { MaxItems: "1000" }), "UserName")),
  },
});
