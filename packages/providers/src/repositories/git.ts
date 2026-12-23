import { ask, type Fetch, ProviderError, soon } from "../http";

/** Where a repository answers to git, and what git says to be let in. */
export type Remote = {
  provider: string;
  /** Such as https://github.com/acme/shop.git */
  url: string;
  headers: () => Promise<Record<string, string>>;
  send: Fetch;
};
/** What a repository looks like from outside: its branches and tags, and the commit of each. */
export type Outline = {
  heads: Record<string, string>;
  /** The commit of the main branch. */
  main: string | undefined;
  /** 2, or 0 for a server that never learned the newer way. */
  version: 0 | 2;
  /** What the server can do. */
  able: Set<string>;
};
export type Wish = {
  /** Commits to bring, with everything they stand on. */
  want: string[];
  /** Commits that were brought before. */
  have: string[];
  /** Only so many commits of each branch, counted from its end. */
  depth?: number;
  /** Files that are larger stay where they are. */
  largest: number;
  signal: AbortSignal;
};

const [flush, delimiter] = ["0000", "0001"];
const line = (text: string) => `${(Buffer.byteLength(text) + 5).toString(16).padStart(4, "0")}${text}\n`;
// GitHub only speaks this protocol with a client whose name begins like this.
const agent = "git/hirz";
const commitName = /^[0-9a-f]{40}$/;

const notGit = (provider: string) =>
  new ProviderError(provider, 0, "no_answer", `${provider} did not answer like a git server.`);
type Packet = Buffer | "flush" | "delimiter" | "end";
/** An answer of git comes in packets, each with its length in front. */
async function* packetsOf(provider: string, body: ReadableStream<Uint8Array> | null): AsyncGenerator<Packet> {
  if (!body) throw notGit(provider);
  let rest: Buffer = Buffer.alloc(0);
  const marks: Packet[] = ["flush", "delimiter", "end"];
  for await (const chunk of body) {
    rest = rest.length ? Buffer.concat([rest, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let at = 0;
    while (rest.length - at >= 4) {
      const head = rest.toString("latin1", at, at + 4);
      if (!/^[0-9a-f]{4}$/i.test(head)) throw notGit(provider);
      const length = Number.parseInt(head, 16);
      if (length < 4) {
        if (!marks[length]) throw notGit(provider);
        yield marks[length];
        at += 4;
        continue;
      }
      if (rest.length - at < length) break;
      const packet = rest.subarray(at + 4, at + length);
      if (packet.toString("latin1", 0, 4) === "ERR ")
        // What it says may be about anything, so only that it refused goes on.
        throw new ProviderError(provider, 403, "refused", `${provider} refused to show the repository.`);
      yield packet;
      at += length;
    }
    rest = rest.subarray(at);
  }
  if (rest.length) throw notGit(provider);
}
const textOf = (packet: Packet) => (typeof packet === "string" ? "" : packet.toString().replace(/\n$/, ""));

const called = async (
  { provider, url, headers, send }: Remote,
  path: string,
  signal: AbortSignal,
  body?: { text: string; version: Outline["version"] },
) => {
  const own = await headers();
  return ask(
    provider,
    () =>
      send(`${url}${path}`, {
        method: body ? "POST" : "GET",
        signal,
        // The way to a repository that moved is asked for at the service. The password follows nobody.
        redirect: "manual",
        headers: {
          ...own,
          "user-agent": agent,
          ...(body?.version !== 0 && { "git-protocol": "version=2" }),
          ...(body && {
            "content-type": "application/x-git-upload-pack-request",
            accept: "application/x-git-upload-pack-result",
          }),
        },
        ...(body && { body: body.text }),
      }),
    async (response) => response,
  );
};

/** Takes the seconds of one small request, so it can be done often. */
export async function lookAt(remote: Remote): Promise<Outline> {
  const { provider } = remote;
  const unusable = (why: string) => new ProviderError(provider, 400, "unusable", `${provider} ${why}`);
  const packets = [];
  const first = await called(remote, "/info/refs?service=git-upload-pack", soon(30));
  for await (const packet of packetsOf(provider, first.body)) packets.push(textOf(packet));
  if (!packets.length) throw notGit(provider);
  const lines = packets.filter((text) => text && !text.startsWith("# service="));
  const heads: Record<string, string> = {};
  let main: string | undefined;
  const add = (hash: string, name: string) => {
    if (!commitName.test(hash)) throw unusable("keeps this repository in a form that is not read here (SHA-256).");
    if (name === "HEAD") main = hash;
    else if (/^refs\/(heads|tags)\//.test(name) && !name.endsWith("^{}")) heads[name] = hash;
  };
  if (lines[0] !== "version 2") {
    const able = new Set(lines[0]?.split("\0")[1]?.trim().split(" "));
    for (const text of lines) {
      const [hash = "", name = ""] = text.split("\0")[0]!.split(" ");
      // This stands there when a repository is still empty.
      if (name !== "capabilities^{}") add(hash, name);
    }
    return { heads, main, version: 0, able };
  }
  const able = new Set(lines.slice(1).flatMap((text) => text.replace(/^fetch=/, "").split(" ")));
  if (lines.includes("object-format=sha256")) add("", "");
  const text = [
    line("command=ls-refs"),
    line(`agent=${agent}`),
    delimiter,
    ...["HEAD", "refs/heads/", "refs/tags/"].map((prefix) => line(`ref-prefix ${prefix}`)),
    flush,
  ].join("");
  const second = await called(remote, "/git-upload-pack", soon(60), { text, version: 2 });
  for await (const packet of packetsOf(provider, second.body)) {
    const [hash = "", name = ""] = textOf(packet).split(" ");
    if (name) add(hash, name);
  }
  return { heads, main, version: 2, able };
}

/** Brings what is new in one pack, and hands it on piece by piece. */
export async function* bring(
  remote: Remote,
  { version, able }: Pick<Outline, "version" | "able">,
  { want, have, depth, largest, signal }: Wish,
): AsyncGenerator<Buffer> {
  const { provider } = remote;
  const options = [
    ...(depth && able.has("shallow") ? [line(`deepen ${depth}`)] : []),
    ...(able.has("filter") ? [line(`filter blob:limit=${largest}`)] : []),
  ];
  const had = have.map((hash) => line(`have ${hash}`));
  const text =
    version === 2
      ? [
          ...[line("command=fetch"), line(`agent=${agent}`), delimiter, line("ofs-delta"), line("no-progress")],
          ...[...want.map((hash) => line(`want ${hash}`)), ...options, ...had, line("done"), flush],
        ]
      : [
          ...want.map((hash, i) => {
            const wishes = ["side-band-64k", "ofs-delta", "no-progress", "filter", "shallow"].filter((one) =>
              able.has(one),
            );
            return line(`want ${hash}${i ? "" : ` ${wishes.join(" ")} agent=${agent}`}`);
          }),
          ...[...options, flush, ...had, line("done")],
        ];
  const answer = await called(remote, "/git-upload-pack", signal, { text: text.join(""), version });
  let begun = version === 0;
  let whole = false;
  try {
    for await (const packet of packetsOf(provider, answer.body)) {
      if (typeof packet === "string") {
        if (packet === "flush" && begun) whole = true;
        continue;
      }
      if (!begun) {
        begun = textOf(packet) === "packfile";
        continue;
      }
      // 1 is the pack, 2 is what it tells people meanwhile, and 3 is why it ends. The older way says NAK before.
      if (packet[0] === 1) yield packet.subarray(1);
      else if (packet[0] === 3)
        throw new ProviderError(provider, 500, "refused", `${provider} stopped while it sent the repository.`);
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(provider, 0, "no_answer", `${provider} stopped in the middle of the repository.`);
  }
  if (!whole) throw new ProviderError(provider, 0, "no_answer", `${provider} stopped in the middle of the repository.`);
}
