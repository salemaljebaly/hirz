import { join } from "node:path";
import type { Repository } from "./repository";

/**
 * Git's own server, behind the address that a host would have. It answers for
 * the repositories that it was given, to whoever says the right password.
 */
export function gitServer(
  all: Record<string, Repository>,
  { password, older }: { password?: string; older?: boolean } = {},
) {
  const asked: { path: string; user: string }[] = [];
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const [, name = "", rest = ""] = /^\/(.+?)\.git(\/.*)$/.exec(url.pathname) ?? [];
    const [user = "", given = ""] = Buffer.from(request.headers.get("authorization")?.split(" ")[1] ?? "", "base64")
      .toString()
      .split(":");
    asked.push({ path: rest, user });
    if (password && given !== password) return new Response("", { status: 401 });
    const repository = all[name];
    if (!repository) return new Response("", { status: 404 });
    const child = Bun.spawn(["git", "http-backend"], {
      env: {
        ...repository.env,
        GIT_PROJECT_ROOT: join(repository.folder, ".git"),
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: rest,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers.get("content-type") ?? "",
        ...(!older && { GIT_PROTOCOL: request.headers.get("git-protocol") ?? "" }),
      },
      stdin: new Uint8Array(await request.arrayBuffer()),
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = Buffer.from(await new Response(child.stdout).arrayBuffer());
    const end = out.indexOf("\r\n\r\n");
    const headers = new Headers(
      out
        .toString("latin1", 0, end)
        .split("\r\n")
        .map((line) => line.split(": ") as [string, string]),
    );
    const status = Number.parseInt(headers.get("status") ?? "200", 10);
    headers.delete("status");
    return new Response(new Uint8Array(out.subarray(end + 4)), { status, headers });
  };
  return { answer, asked };
}
