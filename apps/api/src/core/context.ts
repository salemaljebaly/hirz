import type { Settings } from "@hirz/config";
import type { Database, organizations, projects, Transaction } from "@hirz/db";
import type { Action, Place, Rule } from "@hirz/permissions";
import type { Fetch, Reach } from "@hirz/providers";
import type { Auth } from "./auth";
import type { Emit } from "./events";
import type { Jobs } from "./jobs";
import type { Keys, ProjectKeys } from "./keys";
import type { Log } from "./log";
import type { SendMail } from "./mail";
import type { Telemetry } from "./telemetry";
import type { Usage } from "./usage";

/** What the process has: made once at start. */
export type Services = {
  settings: Settings;
  app: Database;
  system: Database;
  auth: Auth;
  keys: Keys;
  jobs: Jobs;
  log: Log;
  mail: SendMail;
  telemetry: Telemetry;
  usage: Usage;
  /** Every request to somebody else goes through here, so none reaches a private network by accident. */
  send: Fetch;
  /** The same for everything that does not speak HTTP. */
  reach: Reach;
  /** What has to be let go of when the process ends. */
  closing: (() => Promise<void>)[];
};

export type Actor = {
  kind: "user" | "machine" | "agent";
  /** The person or machine whose rights count. */
  principal: { kind: "user" | "machine"; id: string };
  id: string;
  name: string;
  email: string | null;
  secondFactor: boolean | null;
  sessionId?: string;
  /** They have seen the tour of the dashboard. */
  toured?: boolean;
  /**
   * The organisation whose single sign-on let them in. It speaks for its own
   * people and places only: to others, `guarded` says that this person has a
   * second factor, which nobody asked for on that way.
   */
  home?: string;
  guarded?: boolean;
  tokenId?: string;
  assumedBy?: { id: string; name: string };
  /** A token can only narrow what its owner may do. */
  limits: Rule[] | null;
  /** Set only by the worker, for changes the product makes itself. */
  system?: true;
};
export type Organization = typeof organizations.$inferSelect;
export type Project = typeof projects.$inferSelect;

export type ProjectContext = {
  row: Project;
  rules: Rule[];
  can(action: Action, place?: Place): boolean;
  /** Refuses unless it is allowed there. */
  need(action: Action, place?: Place): void;
  /** To open something, what is in memory is mostly enough. */
  keys(sealed: Buffer): Promise<Pick<ProjectKeys, "open">>;
  keys(): Promise<ProjectKeys>;
};

/** What one request has. `tx` is a transaction that sees one organisation. */
export type Context = {
  services: Services;
  tx: Transaction;
  actor: Actor;
  org: Organization;
  rules: Rule[];
  can(action: Action): boolean;
  need(action: Action): void;
  /** What the actor may do in a project, before the limits of a token. */
  rulesIn(projectId: string): Promise<Rule[]>;
  /** Set when the route has `{project}` in its path. */
  project: ProjectContext;
  openProject(idOrSlug: string, options?: { deleted?: boolean }): Promise<ProjectContext>;
  request: { id: string; ip: string; client: string | null; headers: Headers };
  /** Adds to the audit event of this request. Never pass a value here. */
  note(details: { target?: string; projectId?: string } & Record<string, unknown>): void;
  /** Reports to webhooks, channels and live streams of the project. It is stored with everything else, at the very end. */
  emit: Emit;
  /** Runs after the transaction is committed. */
  after(work: () => Promise<void> | void): void;
};
export type OpenContextWithActor = Pick<Context, "services" | "request" | "note" | "after"> & {
  actor: Actor;
  orgId: string | null;
};
