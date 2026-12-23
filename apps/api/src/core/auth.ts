import { timingSafeEqual } from "node:crypto";
import "reflect-metadata";
import { passkey } from "@better-auth/passkey";
import type { Settings } from "@hirz/config";
import { languages } from "@hirz/contracts";
import { sha256 } from "@hirz/crypto";
import { type Database, domains, patience, type Step } from "@hirz/db";
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { getMigrations } from "better-auth/db/migration";
import { twoFactor } from "better-auth/plugins";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Pool } from "pg";
import { z } from "zod";
import { Refusal } from "./errors";
import { clearLimit, limit } from "./limits";
import type { Log } from "./log";
import type { SendMail } from "./mail";
import { firstRunsServer, notBlocked } from "./server-people";
import { wordsFor } from "./words";

/** The caller's address, worked out by us. The browser cannot set it: it is overwritten on every request. */
export const addressHeader = "x-hirz-address";
const accountKey = (email: unknown) => `sign-in/${String(email).toLowerCase()}`;

/** The rule of the domain of an address, when it lets people in through single sign-on only. */
export async function ssoDomain(system: Database, email: string) {
  const [row] = await system
    .select({ id: domains.id, orgId: domains.orgId })
    .from(domains)
    .where(
      and(
        eq(domains.domain, email.toLowerCase().split("@").at(-1) ?? ""),
        eq(domains.enforceSso, "on"),
        isNotNull(domains.verifiedAt),
      ),
    );
  return row;
}
const passKey = (email: string) => `sso-recovery/${sha256(email.toLowerCase())}`;
/** An owner used a recovery code: for a quarter of an hour the password works again. */
export const allowPassword = (system: Database, email: string) =>
  system.execute(sql`insert into rate_limits (key, count, resets_at) values (${passKey(email)}, 1, now() + interval '15 minutes')
    on conflict (key) do update set resets_at = excluded.resets_at`);
async function needSso(system: Database, email: string) {
  if (!(await ssoDomain(system, email))) return;
  const { rows } = await system.execute(
    sql`select 1 from rate_limits where key = ${passKey(email)} and resets_at > now()`,
  );
  if (!rows.length)
    throw new APIError("FORBIDDEN", {
      message: "Your organisation asks you to use single sign-on.",
      code: "SSO_NEEDED",
    });
}

/** Starts a session for somebody whom an outside system vouched for. The server calls it itself; it has no address. */
const enter = {
  id: "hirz-enter",
  endpoints: {
    enter: createAuthEndpoint(
      {
        method: "POST",
        body: z.object({ userId: z.string(), organizationId: z.string(), via: z.string() }),
      },
      async (context) => {
        const { userId, ...more } = context.body;
        const { internalAdapter } = context.context;
        const [session, user] = [
          await internalAdapter.createSession(userId, false, more),
          await internalAdapter.findUserById(userId),
        ];
        if (!session || !user) throw new APIError("INTERNAL_SERVER_ERROR");
        await setSessionCookie(context, { session, user });
        return context.json({ done: true });
      },
    ),
  },
} satisfies BetterAuthPlugin;

function options(settings: Settings, pool: Pool, system: Database, send: SendMail) {
  const provider = (id: string | undefined, secret: string | undefined) =>
    id && secret ? { clientId: id, clientSecret: secret } : undefined;
  const socialProviders = Object.fromEntries(
    Object.entries({
      google: provider(settings.GOOGLE_CLIENT_ID, settings.GOOGLE_CLIENT_SECRET),
      github: provider(settings.GITHUB_CLIENT_ID, settings.GITHUB_CLIENT_SECRET),
      gitlab: provider(settings.GITLAB_CLIENT_ID, settings.GITLAB_CLIENT_SECRET),
    }).filter(([, value]) => value),
  );
  return {
    appName: "Hirz",
    baseURL: settings.HIRZ_URL,
    basePath: "/api/auth",
    secret: settings.HIRZ_SESSION_SECRET,
    database: pool,
    socialProviders,
    // Mails are written in it. The dashboard keeps it the same as the language that is chosen there.
    user: {
      additionalFields: {
        language: { type: "string", required: false, validator: { input: z.enum(languages).nullable() } },
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 200,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 30 * 60,
      requireEmailVerification: settings.HIRZ_CONFIRM_EMAIL,
      sendResetPassword: async ({ user, url }: { user: { email: string }; url: string }) => {
        const { password } = wordsFor((user as { language?: string }).language);
        await send({ to: user.email, subject: password.subject, text: password.text.replace("{url}", url) });
      },
    },
    emailVerification: {
      sendOnSignUp: settings.HIRZ_CONFIRM_EMAIL,
      sendOnSignIn: settings.HIRZ_CONFIRM_EMAIL,
      autoSignInAfterVerification: true,
      expiresIn: 3600,
      sendVerificationEmail: async ({ user, url }: { user: { email: string }; url: string }) => {
        const { confirm } = wordsFor((user as { language?: string }).language);
        await send({ to: user.email, subject: confirm.subject, text: confirm.text.replace("{url}", url) });
      },
    },
    account: {
      accountLinking: { enabled: true, trustedProviders: [], requireLocalEmailVerified: true },
      encryptOAuthTokens: true,
    },
    session: {
      expiresIn: 7 * 24 * 3600,
      updateAge: 24 * 3600,
      additionalFields: {
        organizationId: { type: "string", required: false, input: false },
        assuming: { type: "string", required: false, input: false },
        /** The connection somebody came in through, when it was not a password. */
        via: { type: "string", required: false, input: false },
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/*": { window: 60, max: 20 },
        "/sign-up/*": { window: 3600, max: 30 },
      },
    },
    advanced: {
      cookiePrefix: "hirz",
      useSecureCookies: settings.HIRZ_URL.startsWith("https://"),
      ipAddress: { ipAddressHeaders: [addressHeader] },
      database: { generateId: "uuid" },
    },
    plugins: [
      enter,
      twoFactor({
        issuer: "Hirz",
        otpOptions: {
          sendOTP: async ({ user, otp }) => {
            const { code } = wordsFor((user as { language?: string }).language);
            await send({ to: user.email, subject: code.subject, text: code.text.replace("{code}", otp) });
          },
        },
      }),
      passkey({
        rpName: "Hirz",
        rpID: new URL(settings.HIRZ_URL).hostname,
        origin: settings.HIRZ_URL,
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            // Whatever way was taken, password, passkey or another service, it ends here.
            const { rows: free } = await system.execute(sql`select 1 where ${notBlocked(sql`${session.userId}`)}`);
            if (!free.length)
              throw new APIError("FORBIDDEN", { message: "This account is blocked on this server.", code: "BLOCKED" });
            if (!session.via) {
              const person = await system.execute<{ email: string }>(
                sql`select email from auth."user" where id::text = ${session.userId}`,
              );
              await needSso(system, person.rows[0]?.email ?? "");
            }
            if (session.organizationId) return { data: session };
            // Straight to work: the organisation used last, or else the first one joined.
            const { rows } = await system.execute<{ id: string }>(sql`
              select m.org_id as id from members m
              left join auth."session" s on s."organizationId" = m.org_id::text and s."userId"::text = m.user_id
              join organizations o on o.id = m.org_id
              where m.user_id = ${session.userId} and m.suspended_at is null
              order by o.state = 'open' desc, s."updatedAt" desc nulls last, m.created_at limit 1`);
            return { data: { ...session, organizationId: rows[0]?.id ?? null } };
          },
        },
      },
      user: {
        create: {
          after: async (user) => void (await firstRunsServer(system, user.id)),
          before: async (user, context) => {
            const { HIRZ_SETUP_CODE: code, HIRZ_SIGN_UP: way } = settings;
            if (way === "open" && !code) return;
            const { rows } = await system.execute<{ first: boolean; invited: boolean }>(sql`
              select not exists (select from auth."user") as first, exists (
                select from invitations where email = ${user.email.toLowerCase()} and accepted_at is null and expires_at > now()) as invited`);
            // The first person sets the server up. After that an invitation is needed.
            if (rows[0]?.first) {
              const given = context?.headers?.get("x-hirz-setup-code") ?? "";
              if (!code || timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(code)))) return;
              throw new APIError("FORBIDDEN", {
                message: "This server is new. Open the link that its installation showed.",
                code: "SETUP_CODE_NEEDED",
              });
            }
            if (way !== "open" && !rows[0]?.invited)
              throw new APIError("FORBIDDEN", {
                message: "You need an invitation to sign up here.",
                code: "INVITATION_NEEDED",
              });
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (context) => {
        // One account under attack from many addresses is slowed down as a whole.
        if (context.path === "/sign-in/email" || context.path === "/sign-up/email")
          await needSso(system, String(context.body?.email));
        if (context.path === "/sign-in/email") {
          await limit(system, accountKey(context.body?.email), 10, 15 * 60).catch(asApiError);
        }
      }),
      after: createAuthMiddleware(async (context) => {
        const { newSession } = context.context;
        if (!newSession) return;
        if (context.path === "/sign-in/email") await clearLimit(system, accountKey(context.body?.email));
        if (context.path === "/two-factor/verify-totp") {
          // A code is good for a minute and a half; seeing it once must not be enough to use it again.
          const first = await firstUse(system, newSession.user.id, String(context.body?.code));
          if (first) return;
          await context.context.internalAdapter.deleteSession(newSession.session.token);
          throw new APIError("UNAUTHORIZED", {
            message: "This code was already used. Wait for the next one.",
            code: "INVALID_CODE",
          });
        }
      }),
    },
  } satisfies Parameters<typeof betterAuth>[0];
}

const firstUse = async (system: Database, userId: string, code: string) => {
  const key = `code/${sha256(`${userId}/${code}`)}`;
  const written = await system.execute(sql`
    insert into rate_limits (key, count, resets_at) values (${key}, 1, now() + interval '3 minutes')
    on conflict (key) do update set resets_at = excluded.resets_at where rate_limits.resets_at <= now()`);
  return written.rowCount === 1;
};

function asApiError(error: unknown): never {
  if (error instanceof Refusal) throw new APIError("TOO_MANY_REQUESTS", { message: error.message, code: error.code });
  throw error;
}

export function makeAuth(settings: Settings, system: Database, send: SendMail, log: Log) {
  const pool = new Pool({
    connectionString: settings.DATABASE_URL,
    max: settings.DATABASE_POOL,
    ...patience,
    options: "-c role=hirz_system -c search_path=auth -c statement_timeout=30000",
  });
  pool.on("error", () => {});
  // Its lines go through our log, which knows what must not be written.
  const logger: BetterAuthOptions["logger"] = {
    level: "warn",
    log: (level, message, ...details) => log[level](`Sign-in: ${message}`, details.length ? { details } : {}),
  };
  const onError = (error: unknown) => {
    // A refusal is an answer, not a fault.
    if (!(error instanceof APIError)) log.error("Sign-in failed", { error });
  };
  return Object.assign(betterAuth({ ...options(settings, pool, system, send), logger, onAPIError: { onError } }), {
    close: () => pool.end(),
  });
}
export type Auth = ReturnType<typeof makeAuth>;

/** Creates and updates the sign-in tables. Runs inside the migration lock. */
export const migrateAuth =
  (settings: Settings, system: Database): Step =>
  async (client) => {
    await client.query("create schema if not exists auth");
    const pool = new Pool({
      connectionString: settings.DATABASE_URL,
      max: 2,
      options: "-c search_path=auth",
    });
    try {
      const plan = await getMigrations(options(settings, pool, system, async () => {}));
      await plan.runMigrations();
    } finally {
      await pool.end();
    }
    return `
    grant usage on schema auth to hirz_system, hirz_app;
    grant select, insert, update, delete on all tables in schema auth to hirz_system;
    revoke all on all tables in schema auth from hirz_app;
    grant select (id, name, email, image, "twoFactorEnabled") on auth."user" to hirz_app;
    alter table auth."user" enable row level security;
    drop policy if exists system on auth."user";
    drop policy if exists colleagues on auth."user";
    create policy system on auth."user" to hirz_system using (true) with check (true);
    create policy colleagues on auth."user" for select to hirz_app
      using (exists (select from public.members m where m.user_id = "user".id::text));
  `;
  };
