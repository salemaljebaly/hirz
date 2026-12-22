import type { ConnectionSettings } from "@hirz/contracts";
import { bearer, type Fetch, graphql, renewing, rest } from "../http";
import { type Choice, oneByOne, syncing } from "../sync";

export function spaceliftConnection({ account, keyId, keySecret }: ConnectionSettings<"spacelift">, send: Fetch) {
  const base = `https://${account}.app.spacelift.io`;
  const open = graphql("Spacelift", rest("Spacelift", base, {}, send), "/graphql");
  const signIn = renewing(async () => {
    const { apiKeyUser } = await open(
      "mutation($id: ID!, $secret: String!) { apiKeyUser(id: $id, secret: $secret) { jwt validUntil } }",
      { id: keyId, secret: keySecret },
    );
    return { jwt: apiKeyUser.jwt as string, until: apiKeyUser.validUntil * 1000 };
  });
  const api = rest("Spacelift", base, async () => bearer((await signIn()).jwt), send);
  const ask = graphql("Spacelift", api, "/graphql");
  return { ask, check: async () => (await ask("{ viewer { id name } }")).viewer.name as string };
}
type Spacelift = ReturnType<typeof spaceliftConnection>;
type Element = { id: string; type: string; checksum: string };

export const spaceliftSync = syncing<Spacelift, "spacelift">("spacelift", {
  place({ ask }, { stack, context }) {
    const [kind, at] = stack ? ["stack", stack] : ["context", context];
    return {
      async read() {
        const found = await ask(`query($at: ID!) { ${kind}(id: $at) { config { id type checksum } } }`, { at });
        const list: Element[] = found[kind!]?.config ?? [];
        return list
          .filter(({ type }) => type === "ENVIRONMENT_VARIABLE")
          .map(({ id, checksum }) => ({ key: id, mark: checksum }));
      },
      apply: oneByOne({
        write: (id, value) =>
          ask(`mutation($at: ID!, $config: ConfigInput!) { ${kind}ConfigAdd(${kind}: $at, config: $config) { id } }`, {
            at,
            config: { id, value, type: "ENVIRONMENT_VARIABLE", writeOnly: true },
          }),
        remove: ({ key }) =>
          ask(`mutation($at: ID!, $id: ID!) { ${kind}ConfigDelete(${kind}: $at, id: $id) { id } }`, { at, id: key }),
      }),
    };
  },
  choices: {
    stack: async ({ ask }) => (await ask("{ stacks { id name } }")).stacks.map(choice),
    context: async ({ ask }) => (await ask("{ contexts { id name } }")).contexts.map(choice),
  },
});
const choice = ({ id, name }: { id: string; name: string }): Choice => ({ value: id, label: name });
