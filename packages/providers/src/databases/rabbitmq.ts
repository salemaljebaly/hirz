import type { ConnectionSettings } from "@hirz/contracts";
import { issuing } from "../credentials";
import { basic, type Fetch, orNone, part, rest, slashless, trusting } from "../http";
import { named } from "../sync";

export function rabbitConnection({ url, user, password, ca }: ConnectionSettings<"rabbitmq">, send: Fetch) {
  const api = rest("RabbitMQ", `${slashless(url)}/api`, basic(user, password), trusting(send, ca));
  return { api, check: async () => (await api("GET", "/whoami")).name as string };
}
type Rabbit = ReturnType<typeof rabbitConnection>;

export const rabbitDynamic = issuing<Rabbit, "rabbit-mq">("rabbit-mq", {
  issuer: ({ api }, { vhost, read, write, configure, tags }) => ({
    async issue({ name, password }) {
      await api("PUT", `/users/${part(name)}`, { password, tags: tags.join(",") });
      await api("PUT", `/permissions/${part(vhost)}/${part(name)}`, { read, write, configure });
      return { fields: { username: name, password, vhost } };
    },
    async remove({ name }) {
      await orNone(api("DELETE", `/users/${part(name)}`));
      // Connections that are open know nothing about it.
      await orNone(api("DELETE", `/connections/username/${part(name)}`));
    },
  }),
  choices: {
    vhost: async ({ api }) => named((await api<{ name: string }[]>("GET", "/vhosts")).map(({ name }) => name)),
  },
});
