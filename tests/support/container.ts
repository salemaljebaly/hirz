import { $ } from "bun";

/** A throw-away container of the real thing. It is gone when the test ends, also when it fails. */
export async function container(
  image: string,
  options: {
    port: number;
    env?: Record<string, string>;
    args?: string[];
    command?: string[];
    ready?: (at: string, id: string) => Promise<boolean>;
  },
) {
  const env = Object.entries(options.env ?? {}).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
  const id = (
    await $`docker run -d --rm -p 127.0.0.1::${options.port} ${env} ${options.args ?? []} ${image} ${options.command ?? []}`
      .quiet()
      .text()
  ).trim();
  // Awaited here: a command of the shell starts only when somebody asks for its end.
  const stop = async () => void (await $`docker rm -fv ${id}`.quiet().nothrow());
  try {
    const address = (await $`docker port ${id} ${options.port}`.quiet().text()).trim().split("\n")[0]!;
    const ready = options.ready ?? ((at: string) => fetch(`http://${at}/`).then(() => true));
    for (let i = 0; !(await ready(address, id).catch(() => false)); i++) {
      if (i > 300) throw new Error(`${image} did not start:\n${await $`docker logs --tail 40 ${id}`.nothrow().text()}`);
      await Bun.sleep(200);
    }
    return {
      id,
      address,
      url: `http://${address}`,
      stop,
      run: (...command: string[]) => $`docker exec ${id} ${command}`.quiet().text(),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
