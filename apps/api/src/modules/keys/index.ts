import { hash as hashOf } from "node:crypto";
import { cleanName } from "@hirz/certificates";
import { type AnswerInput, contract, type KeyKind, type KeyUse, keyFacts } from "@hirz/contracts";
import {
  type Algorithm,
  type AlgorithmName,
  CannotOpen,
  type Hash,
  materialText,
  NotThisKey,
  publicJwk,
  publicPem,
  readMaterial,
  type Signed,
  type Signer,
  sameBytes,
  sizes,
} from "@hirz/crypto";
import { isDuplicate, kmsKeys, kmsVersions, type PolicyStep } from "@hirz/db";
import type { ProjectAction } from "@hirz/permissions";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { refuse } from "../../core/access";
import type { Context } from "../../core/context";
import { done, notFound, Refusal } from "../../core/errors";
import type { Api } from "../../core/server";
import { checkSteps } from "../approvals";
import {
  addVersion,
  after,
  algorithmOf,
  enough,
  type KeyRow,
  openMaterial,
  rotate,
  stageOf,
  Uses,
  type VersionRow,
} from "./engine";
import { askToSign, endPermit, permitsOf, placeOf, requestWith, signersOf, takePermit } from "./signing";

const wrong = (field: string, problem: string) =>
  new Refusal("invalid_request", problem, { problems: [{ field: `body.${field}`, problem }] });
const does: Record<KeyUse, string> = {
  encrypt: "encrypts",
  sign: "signs",
  mac: "makes authentication codes",
  agree: "agrees on secrets",
};
const base64 = (bytes: Buffer) => bytes.toString("base64");
const bytes = (text: string) => Buffer.from(text, "base64");
const show = (row: KeyRow): AnswerInput<typeof contract.keys.list>["items"][number] => ({
  id: row.id,
  name: row.name,
  description: row.description,
  kind: row.kind as KeyKind,
  use: keyFacts(row.kind as KeyKind).use,
  state: row.removeAt ? "removing" : row.state,
  removeAt: row.removeAt?.toISOString() ?? null,
  exportable: row.exportable,
  rotateDays: row.rotateDays,
  nextRotationAt: row.nextRotationAt?.toISOString() ?? null,
  version: row.version,
  approval: row.approval,
  kmip: row.kmip && { client: row.kmipClientId, stage: stageOf(row) },
  createdAt: row.createdAt.toISOString(),
});

/** The version is part of what we answer, so a new one never breaks an old text. */
const written = ({ version }: VersionRow, sealed: Buffer) => ({
  ciphertext: `hirz:${version}:${base64(sealed)}`,
  version,
});
const parts = (ciphertext: string): [version: number, sealed: Buffer] => {
  const [, version, sealed] = ciphertext.split(":") as [string, string, string];
  return [Number(version), bytes(sealed)];
};
/** One sentence for everything that can be wrong, so nobody learns anything by trying. */
const unopened = (error: unknown): never => {
  if (!(error instanceof CannotOpen)) throw error;
  throw wrong("ciphertext", "This does not open: another key or another context was used, or it was changed.");
};
/** Reads a key that somebody brought. What is wrong with it is said, and never what it is. */
function brought(kind: string, text: string) {
  try {
    return readMaterial(algorithmOf(kind), text);
  } catch (error) {
    if (error instanceof NotThisKey) throw wrong("material", error.message);
    throw error;
  }
}

export function keysModule(api: Api) {
  const uses = new Uses(api.services.app, api.services.log);
  api.services.closing.push(() => uses.stop());

  const find = async (ctx: Context, key: string, action: ProjectAction, lock = false): Promise<KeyRow> => {
    const query = ctx.tx
      .select()
      .from(kmsKeys)
      .where(
        and(eq(kmsKeys.projectId, ctx.project.row.id), or(eq(kmsKeys.name, key), sql`${kmsKeys.id}::text = ${key}`)),
      )
      // Somebody may name a key like the id of another one.
      .orderBy(desc(sql`${kmsKeys.id}::text = ${key}`))
      .limit(1);
    const [row] = await (lock ? query.for("update") : query);
    const place = placeOf(row?.name ?? "");
    if (!row || !(ctx.project.can("keys.read", place) || ctx.project.can(action, place))) throw notFound("The key");
    ctx.project.can(action, place) || refuse(action, { name: row.name });
    ctx.note({ target: row.name });
    return row;
  };
  const full = async (ctx: Context, row: KeyRow) => {
    const versions = await ctx.tx
      .select()
      .from(kmsVersions)
      .where(eq(kmsVersions.keyId, row.id))
      .orderBy(desc(kmsVersions.version));
    return {
      ...show(row),
      versions: versions.map(({ version, state, origin, uses, lastUsedAt, createdAt }) => ({
        ...{ version, state, origin, uses },
        lastUsedAt: lastUsedAt?.toISOString() ?? null,
        createdAt: createdAt.toISOString(),
      })),
    };
  };
  const versionOf = async (ctx: Context, row: KeyRow, version: number): Promise<VersionRow> => {
    const [found] = await ctx.tx
      .select()
      .from(kmsVersions)
      .where(and(eq(kmsVersions.keyId, row.id), eq(kmsVersions.version, version)));
    if (!found) throw notFound(`Version ${version} of the key ${row.name}`);
    return found;
  };
  const working = (row: KeyRow, version?: VersionRow) => {
    if (row.removeAt) throw new Refusal("conflict", `The key ${row.name} is being deleted. Restore it first.`);
    if (row.state === "off") throw new Refusal("conflict", `The key ${row.name} is turned off.`);
    if (version?.state === "off")
      throw new Refusal("conflict", `Version ${version.version} of the key ${row.name} is turned off.`);
  };
  /** A key that works and is made for this, together with one of its versions. */
  const ready = async <U extends KeyUse>(
    ctx: Context,
    key: string,
    action: ProjectAction,
    use: U,
    version?: (row: KeyRow) => number,
  ) => {
    const row = await find(ctx, key, action);
    const algorithm = algorithmOf(row.kind);
    if (algorithm.use !== use)
      throw new Refusal("invalid_request", `The key ${row.name} ${does[algorithm.use]}. It cannot do this.`);
    working(row);
    const chosen = await versionOf(ctx, row, version?.(row) ?? row.version);
    working(row, chosen);
    if (row.kmip && (action === "keys.encrypt" || action === "keys.sign")) {
      if (stageOf(row) !== "active")
        throw new Refusal("conflict", `The key ${row.name} is not active. The program that made it says so.`);
      if (chosen.uses > enough)
        throw new Refusal(
          "conflict",
          `The key ${row.name} was used as often as is safe. Its program has to make another.`,
        );
    }
    ctx.note({ version: chosen.version });
    return {
      row,
      version: chosen,
      algorithm: algorithm as Extract<Algorithm, { use: U }>,
      open: async () => {
        uses.add(row, chosen.version);
        return openMaterial(ctx, row, chosen);
      },
    };
  };
  type Ready = Awaited<ReturnType<typeof ready<"encrypt">>>;
  const encrypt = async ({ row, algorithm, version, open }: Ready, text: Buffer, context: string) => {
    if (algorithm.most !== undefined && text.length > algorithm.most)
      throw wrong(
        "text",
        `The key ${row.name} encrypts ${algorithm.most} bytes at most. Make a data key for anything longer.`,
      );
    const sealed = algorithm.encrypt(await open(), text, Buffer.from(context));
    return written(version, sealed);
  };
  const decrypt = async (ctx: Context, key: string, ciphertext: string, context: string) => {
    const [number, sealed] = parts(ciphertext);
    const used = await ready(ctx, key, "keys.decrypt", "encrypt", () => number);
    try {
      return { ...used, text: used.algorithm.decrypt(await used.open(), sealed, Buffer.from(context)) };
    } catch (error) {
      return unopened(error);
    }
  };
  type Asked = { message?: string | undefined; digest?: string | undefined; hash?: Hash | undefined };
  /** What is signed and with which hash, once it fits the key. */
  const signedWith = (row: KeyRow, algorithm: Signer, { message, digest, hash }: Asked) => {
    const chosen = hash ?? algorithm.hashes[0];
    if (hash && !algorithm.hashes.includes(hash))
      throw wrong(
        "hash",
        algorithm.hashes.length
          ? `The key ${row.name} signs with ${algorithm.hashes.join(", ")}.`
          : `The key ${row.name} takes no hash.`,
      );
    if (digest !== undefined) {
      if (!algorithm.takesDigest || !chosen) throw wrong("digest", `The key ${row.name} needs the message itself.`);
      if (bytes(digest).length !== sizes[chosen])
        throw wrong("digest", `A hash made with ${chosen} has ${sizes[chosen]} bytes.`);
    }
    const what: Signed = digest === undefined ? { message: bytes(message!) } : { digest: bytes(digest) };
    return { what, hash: chosen ?? "sha256" };
  };
  /** Tries the versions that are on, the newest first. */
  const anyVersion = async (
    ctx: Context,
    row: KeyRow,
    asked: number | undefined,
    fits: (version: VersionRow) => boolean | Promise<boolean>,
  ) => {
    const versions = await ctx.tx
      .select()
      .from(kmsVersions)
      .where(
        and(
          eq(kmsVersions.keyId, row.id),
          eq(kmsVersions.state, "on"),
          asked === undefined ? undefined : eq(kmsVersions.version, asked),
        ),
      )
      .orderBy(desc(kmsVersions.version));
    for (const version of versions)
      if (await fits(version)) {
        uses.add(row, version.version);
        ctx.note({ valid: true, version: version.version });
        return { valid: true, version: version.version };
      }
    ctx.note({ valid: false });
    return { valid: false, version: null };
  };
  const taken = (error: unknown): never => {
    if (isDuplicate(error)) throw new Refusal("already_exists", "There is a key with this name in the project.");
    throw error;
  };

  /** A yes that somebody can go around is worth nothing. */
  const mayNeedYes = async (
    ctx: Context,
    { kind, exportable, kmip }: Pick<KeyRow, "kind" | "exportable" | "kmip">,
    steps: PolicyStep[],
  ) => {
    if (algorithmOf(kind).use !== "sign") throw wrong("approval", "Only for signing somebody can say yes.");
    if (exportable) throw wrong("approval", "Whoever takes this key out needs nobody's yes. Forbid that first.");
    if (kmip) throw wrong("approval", "This key belongs to a program that cannot wait for a yes.");
    await checkSteps(ctx, steps);
  };

  api.group("keys", contract.keys, {
    list: async (ctx) => {
      const rows = await ctx.tx
        .select()
        .from(kmsKeys)
        .where(eq(kmsKeys.projectId, ctx.project.row.id))
        .orderBy(asc(kmsKeys.name));
      return { items: rows.filter(({ name }) => ctx.project.can("keys.read", placeOf(name))).map(show) };
    },
    get: async (ctx, { params }) => full(ctx, await find(ctx, params.key, "keys.read")),
    create: async (ctx, { body }) => {
      const { name, kind, description, exportable, rotateDays, approval } = body;
      ctx.project.need("keys.manage", placeOf(name));
      if (approval.length) await mayNeedYes(ctx, { kind, exportable, kmip: null }, approval);
      const given = body.material === undefined ? undefined : brought(kind, body.material);
      const [row] = await ctx.tx
        .insert(kmsKeys)
        .values({
          ...{ orgId: ctx.org.id, projectId: ctx.project.row.id, name, kind, description, exportable, approval },
          ...(rotateDays && { rotateDays, nextRotationAt: after(rotateDays) }),
        })
        .returning()
        .catch(taken);
      await addVersion(ctx, row!, 1, given);
      ctx.note({ target: name, kind, exportable, imported: !!given });
      return full(ctx, row!);
    },
    update: async (ctx, { params, body }) => {
      const before = await find(ctx, params.key, "keys.manage", true);
      const { rotateDays, name, ...rest } = body;
      if (name !== undefined) ctx.project.need("keys.manage", placeOf(name));
      if (!Object.keys(body).length) return full(ctx, before);
      if (before.kmip && rotateDays)
        throw new Refusal("conflict", `The key ${before.name} belongs to a program that makes its new keys itself.`);
      if (body.approval?.length)
        await mayNeedYes(ctx, { ...before, exportable: body.exportable ?? before.exportable }, body.approval);
      const [row] = await ctx.tx
        .update(kmsKeys)
        .set({
          ...rest,
          ...(name !== undefined && { name }),
          ...(rotateDays !== undefined && {
            rotateDays,
            nextRotationAt: rotateDays === null ? null : after(rotateDays),
          }),
        })
        .where(eq(kmsKeys.id, before.id))
        .returning()
        .catch(taken);
      ctx.note(body);
      return full(ctx, row!);
    },
    delete: async (ctx, { params, query }) => {
      const { id, name, removeAt } = await find(ctx, params.key, "keys.manage", true);
      if (removeAt) throw new Refusal("conflict", `The key ${name} is being deleted already.`);
      const [row] = await ctx.tx
        .update(kmsKeys)
        .set({ removeAt: after(query.days) })
        .where(eq(kmsKeys.id, id))
        .returning();
      ctx.note({ days: query.days });
      ctx.emit("key.removing", { id, name, at: row!.removeAt!.toISOString() });
      return full(ctx, row!);
    },
    restore: async (ctx, { params }) => {
      const { id } = await find(ctx, params.key, "keys.manage", true);
      const [row] = await ctx.tx.update(kmsKeys).set({ removeAt: null }).where(eq(kmsKeys.id, id)).returning();
      return full(ctx, row!);
    },
    rotate: async (ctx, { params, body }) => {
      const row = await find(ctx, params.key, "keys.manage", true);
      working(row);
      if (row.kmip)
        throw new Refusal("conflict", `The key ${row.name} belongs to a program that makes its new keys itself.`);
      const given = body.material === undefined ? undefined : brought(row.kind, body.material);
      return full(ctx, await rotate(ctx, row, given));
    },
    version: async (ctx, { params, body }) => {
      const row = await find(ctx, params.key, "keys.manage", true);
      const number = Number(params.version);
      const { version } = await versionOf(ctx, row, Number.isSafeInteger(number) && number < 2 ** 31 ? number : 0);
      if (version === row.version && body.state === "off")
        throw new Refusal("conflict", "This is the newest version. Turn the whole key off, or rotate it first.");
      await ctx.tx
        .update(kmsVersions)
        .set({ state: body.state })
        .where(and(eq(kmsVersions.keyId, row.id), eq(kmsVersions.version, version)));
      ctx.note({ version, state: body.state });
      return full(ctx, row);
    },
    export: async (ctx, { params, body }) => {
      const row = await find(ctx, params.key, "keys.export");
      if (!row.exportable)
        throw new Refusal("protected", `The key ${row.name} was not made to be exported. It never leaves.`);
      working(row);
      const version = await versionOf(ctx, row, body.version ?? row.version);
      ctx.note({ version: version.version });
      return {
        version: version.version,
        material: materialText(algorithmOf(row.kind), await openMaterial(ctx, row, version)),
      };
    },
    publicKey: async (ctx, { params, query }) => {
      const row = await find(ctx, params.key, "keys.read");
      const { version, publicKey } = await versionOf(ctx, row, query.version ?? row.version);
      if (!publicKey) throw new Refusal("invalid_request", `The key ${row.name} has no public half.`);
      return { version, pem: publicPem(publicKey), jwk: publicJwk(row.kind as AlgorithmName, publicKey) };
    },

    encrypt: async (ctx, { params, body }) =>
      encrypt(await ready(ctx, params.key, "keys.encrypt", "encrypt"), bytes(body.text), body.context),
    decrypt: async (ctx, { params, body }) => {
      const { text, version } = await decrypt(ctx, params.key, body.ciphertext, body.context);
      return { text: base64(text), version: version.version };
    },
    reencrypt: async (ctx, { params, body }) => {
      const { text, row } = await decrypt(ctx, params.key, body.ciphertext, body.context);
      const answer = await encrypt(
        await ready(ctx, body.to ?? row.id, "keys.encrypt", "encrypt"),
        text,
        body.newContext ?? body.context,
      );
      ctx.note({ target: row.name, to: body.to });
      return answer;
    },
    dataKey: async (ctx, { params, body }) => {
      const key = Buffer.from(crypto.getRandomValues(new Uint8Array(body.bytes)));
      const sealed = await encrypt(await ready(ctx, params.key, "keys.encrypt", "encrypt"), key, body.context);
      return { ...sealed, key: body.sealedOnly ? null : base64(key) };
    },
    sign: async (ctx, { params, body }) => {
      const { row, algorithm, version, open } = await ready(
        ctx,
        params.key,
        "keys.sign",
        "sign",
        body.version === undefined ? undefined : () => body.version!,
      );
      const { what, hash } = signedWith(row, algorithm, body);
      await takePermit(ctx, row);
      // So that the audit log can say later whether something was signed here, and by whom.
      ctx.note({ signed: "digest" in what ? what.digest.toString("hex") : hashOf("sha256", what.message, "hex") });
      const made = algorithm.sign(await open(), what, hash);
      return {
        signature: base64(body.format === "raw" && algorithm.raw ? algorithm.raw.from(made) : made),
        version: version.version,
      };
    },
    signers: signersOf,
    askToSign: async (ctx, { params, body }) => askToSign(ctx, await find(ctx, params.key, "keys.sign"), body),
    permits: async (ctx, { params }) => permitsOf(ctx, await find(ctx, params.key, "keys.read")),
    endPermit: async (ctx, { params }) => {
      await endPermit(ctx, await find(ctx, params.key, "keys.manage"), params.permit);
      return done;
    },
    certificateRequest: async (ctx, { params, body: { names, ...subject } }) => {
      const row = await find(ctx, params.key, "keys.manage");
      const clean = names.map((name) => {
        const found = cleanName(name);
        if (!found) throw wrong("names", `${name.slice(0, 100)} is not a name that a certificate can have.`);
        return found;
      });
      const { version, request } = await requestWith(ctx, row.id, subject, clean);
      ctx.note({ version, subject });
      return { request };
    },
    verify: async (ctx, { params, body }) => {
      const { row, algorithm } = await ready(ctx, params.key, "keys.verify", "sign");
      const { what, hash } = signedWith(row, algorithm, body);
      let signature: Buffer = bytes(body.signature);
      if (body.format === "raw" && algorithm.raw)
        try {
          signature = algorithm.raw.to(signature);
        } catch {
          return { valid: false, version: null };
        }
      return anyVersion(ctx, row, body.version, (version) =>
        algorithm.verify(version.publicKey!, what, hash, signature),
      );
    },
    mac: async (ctx, { params, body }) => {
      const { algorithm, version, open } = await ready(ctx, params.key, "keys.sign", "mac");
      return { mac: base64(algorithm.mac(await open(), bytes(body.message))), version: version.version };
    },
    verifyMac: async (ctx, { params, body }) => {
      const { row, algorithm } = await ready(ctx, params.key, "keys.verify", "mac");
      const [message, mac] = [bytes(body.message), bytes(body.mac)];
      return anyVersion(ctx, row, body.version, async (version) =>
        sameBytes(algorithm.mac(await openMaterial(ctx, row, version), message), mac),
      );
    },
    encapsulate: async (ctx, { params }) => {
      const { algorithm, version } = await ready(ctx, params.key, "keys.encrypt", "agree");
      const { secret, ciphertext } = await algorithm.encapsulate(version.publicKey!);
      return { secret: base64(secret), ...written(version, ciphertext) };
    },
    decapsulate: async (ctx, { params, body }) => {
      const [number, sealed] = parts(body.ciphertext);
      const { algorithm, version, open } = await ready(ctx, params.key, "keys.decrypt", "agree", () => number);
      const secret = await algorithm.decapsulate(await open(), sealed).catch(unopened);
      return { secret: base64(secret), version: version.version };
    },
  });
}
