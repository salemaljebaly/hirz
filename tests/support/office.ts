import { Authority, newPair } from "@hirz/certificates";
import { service } from "@hirz/providers/services";
import { $ } from "bun";
import { container } from "./container";
import { officeImage } from "./programs";

const password = "correct-Horse-1";
const root = "DC=corp,DC=test";
/** A domain like those of Windows: Samba answers as its controller. Its administrator is `Administrator`. */
export async function windowsDomain() {
  const image = await officeImage();
  const authority = await Authority.make("Corp");
  const { key, publicKey } = await newPair("rsa-2048");
  const certificate = authority.sign({
    name: "localhost",
    names: ["localhost"],
    for: "server",
    key: publicKey,
    days: 2,
  });
  const settings = (address: string) => ({
    ...{ url: `ldaps://localhost:${address.split(":")[1]}`, ca: authority.certificate },
    ...{ bindDn: "Administrator@corp.test", password },
  });
  const server = await container(image, {
    port: 636,
    env: { PASSWORD: password, KEY: key, CERTIFICATE: certificate, AUTHORITY: authority.certificate },
    command: ["sh", "/domain.sh"],
    ready: async (address) => {
      await service("ldap", settings(address), fetch, async (host, port) => ({ host, port })).check();
      return true;
    },
  });
  const tool = (...args: string[]) => server.run("samba-tool", ...args);
  return {
    ...server,
    ...{ settings: settings(server.address), root, password, tool },
    user: (name: string, ...more: string[]) => tool("user", "create", name, password, ...more),
    /** Changes what the domain says about somebody, in the words of LDIF. */
    change: (dn: string, lines: string) =>
      $`docker exec -i ${server.id} ldbmodify -H /var/lib/samba/private/sam.ldb < ${new Response(`dn: ${dn}\nchangetype: modify\n${lines}\n`)}`.quiet(),
  };
}

/** Ubuntu with SSH. `keeper` looks after it and may do so as root. */
export async function linuxServer() {
  const server = await container(await officeImage(), {
    port: 22,
    env: { PASSWORD: password },
    command: ["sh", "/server.sh"],
    ready: async (_, id) => /Server listening/.test(await $`docker logs ${id} 2>&1`.quiet().text()),
  });
  const port = Number(server.address.split(":")[1]);
  return {
    ...{ ...server, password, settings: { host: "localhost", port, user: "keeper", password } },
    /** Somebody sits down at a terminal. Only that counts as signing in for the system. */
    signIn: (username: string) =>
      server.run(
        ...["runuser", "-l", username, "-c"],
        `umask 077; mkdir -p ~/.ssh && ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519 && cp ~/.ssh/id_ed25519.pub ~/.ssh/authorized_keys &&
          ssh -tt -o StrictHostKeyChecking=accept-new localhost true`,
      ),
  };
}

/**
 * A server with a desktop that one sees over RDP, as FreeRDP makes it. Whoever
 * changes a password elsewhere tells it with `accept`.
 */
export async function desktop(name: string, domain?: string) {
  const server = await container(await officeImage(), {
    port: 3389,
    env: { NAME: name, PASSWORD: password, ...(domain && { DOMAIN: domain }) },
    command: ["sh", "/desktop.sh"],
    // It writes nothing when it is there. 0D3D is the port, and 0A means that it listens.
    ready: async (_, id) => /:0D3D \S+ 0A/.test(await $`docker exec ${id} cat /proc/net/tcp`.quiet().text()),
  });
  const sh = (script: string) => server.run("sh", "-c", script);
  return {
    ...{ ...server, name, password, port: Number(server.address.split(":")[1]) },
    accept: (word: string, who = name) =>
      server.run(
        ...[
          "sh",
          "-c",
          'winpr-hash3 -u "$0" -p "$1" ${2:+-d "$2"} -v 1 -f sam > /tmp/sam.new && mv /tmp/sam.new /tmp/sam',
        ],
        ...[who, word, domain ?? ""],
      ),
    sh,
  };
}
