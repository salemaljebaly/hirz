import { join } from "node:path";
import { $ } from "bun";

const root = join(import.meta.dir, "../..");
const at = (path: string) => join(root, "sdks", path);

/** How to prepare and start the small program that drives each SDK. */
export const languages: Record<string, { build?: () => Promise<unknown>; start: string[]; background: boolean }> = {
  typescript: { start: [process.execPath, join(root, "packages/sdk/driver.ts")], background: true },
  python: { start: ["python3", at("python/driver.py")], background: true },
  go: {
    build: () => $`go build -o /tmp/hirz-driver-go ./internal/driver`.cwd(at("go")).quiet(),
    start: ["/tmp/hirz-driver-go"],
    background: true,
  },
  java: {
    build: () =>
      $`mvn -q -DskipTests test-compile dependency:build-classpath -Dmdep.outputFile=target/classpath`
        .cwd(at("java"))
        .quiet(),
    start: ["sh", "-c", `exec java -cp "target/classes:target/test-classes:$(cat target/classpath)" dev.hirz.Driver`],
    background: true,
  },
  dotnet: {
    build: () => $`dotnet build Driver -c Release -v q --nologo`.cwd(at("dotnet")).quiet(),
    start: ["dotnet", at("dotnet/Driver/bin/Release/net10.0/Driver.dll")],
    background: true,
  },
  ruby: { start: ["ruby", at("ruby/driver.rb")], background: true },
  // PHP has one thread, so a listener is called on the next read.
  php: { start: ["php", at("php/driver.php")], background: false },
  rust: {
    build: () => $`cargo build -q --release --example driver`.cwd(at("rust")).quiet(),
    start: [at("rust/target/release/examples/driver")],
    background: true,
  },
};

export type Problem = { status: number; code: string; message: string };
export function driver(language: string) {
  const { start } = languages[language]!;
  const child = Bun.spawn(start, {
    cwd: language === "java" ? at("java") : root,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HIRZ_URL: "", HIRZ_TOKEN: "", DOTNET_NOLOGO: "1" },
  });
  const problems = new Response(child.stderr).text();
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  const line = async () => {
    while (!rest.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`The ${language} program ended: ${await problems}`);
      rest += decoder.decode(value, { stream: true });
    }
    const end = rest.indexOf("\n");
    const text = rest.slice(0, end);
    rest = rest.slice(end + 1);
    return text;
  };
  const ask = async (command: string, input: object = {}) => {
    child.stdin.write(`${JSON.stringify({ do: command, ...input })}\n`);
    child.stdin.flush();
    return JSON.parse(await line());
  };
  return {
    /** Runs a command that has to work. */
    async do(command: string, input: object = {}) {
      const answer = await ask(command, input);
      if (answer.error) throw new Error(`${language} ${command}: ${JSON.stringify(answer.error)}`);
      return answer;
    },
    /** Runs a command that has to be refused. */
    async refused(command: string, input: object = {}): Promise<Problem> {
      const answer = await ask(command, input);
      if (!answer.error) throw new Error(`${language} ${command} was allowed.`);
      return answer.error;
    },
    stop: () => child.kill(),
  };
}

/** Stands between an SDK and the server. It counts what passes and can break the way in every way a network does. */
export function gate(target: string) {
  let broken: ((request: Request) => Response | undefined) | undefined;
  const seen: { method: string; path: string; status: number; key: string | null }[] = [];
  const options = {
    async fetch(request: Request) {
      const { pathname, search } = new URL(request.url);
      const note = (response: Response) => {
        seen.push({
          method: request.method,
          path: pathname,
          status: response.status,
          key: request.headers.get("idempotency-key"),
        });
        return response;
      };
      const failure = broken?.(request);
      if (failure) return note(failure);
      const headers = new Headers(request.headers);
      headers.delete("accept-encoding");
      const body = request.method === "GET" ? undefined : await request.arrayBuffer();
      const response = await fetch(target + pathname + search, { method: request.method, headers, body });
      return note(response);
    },
  };
  let server = Bun.serve({ port: 0, ...options });
  const port = server.port!;
  return {
    url: `http://localhost:${port}`,
    seen,
    break: (how?: typeof broken) => {
      broken = how;
    },
    async close() {
      await server.stop(true);
    },
    open() {
      server = Bun.serve({ port, ...options });
    },
  };
}
