import { $ } from "bun";
import { container } from "./container";

const image = "linuxserver/openssh-server:latest";
/** A real OpenSSH server with one user, `deploy`, and the key that opens it. */
export async function sshServer() {
  const made =
    await $`docker run --rm --entrypoint sh ${image} -c ${"ssh-keygen -q -t ed25519 -N '' -f /tmp/k && cat /tmp/k.pub /tmp/k"}`
      .quiet()
      .text();
  const at = made.indexOf("\n") + 1;
  const server = await container(image, {
    port: 2222,
    env: { USER_NAME: "deploy", PUBLIC_KEY: made.slice(0, at).trim(), SUDO_ACCESS: "true" },
    ready: async (_, id) =>
      (
        await $`docker exec ${id} sh -c ${"ls /config/.ssh/authorized_keys && ls /config/ssh_host_keys/ssh_host_ed25519_key.pub && pgrep sshd"}`
          .quiet()
          .nothrow()
      ).exitCode === 0,
  });
  return {
    ...server,
    privateKey: made.slice(at),
    settings: {
      ...{ host: "localhost", port: Number(server.address.split(":")[1]), username: "deploy" },
      hostKey: (await server.run("cat", "/config/ssh_host_keys/ssh_host_ed25519_key.pub")).trim(),
    },
  };
}
