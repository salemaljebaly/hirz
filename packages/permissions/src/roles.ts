import { organizationActions, projectActions } from "./actions";
import type { Rule } from "./evaluate";

export type Role = { slug: string; name: string; description: string; rules: Rule[] };
const allow = (...actions: string[]): Rule => ({ effect: "allow", actions });
const except = (all: object, ...without: string[]) => Object.keys(all).filter((a) => !without.includes(a));

export const organizationRoles: Role[] = [
  {
    slug: "owner",
    name: "Owner",
    description: "Everything, in every project.",
    rules: [allow("*")],
  },
  {
    slug: "admin",
    name: "Administrator",
    description: "Runs the organisation. Sees a project only when added to it.",
    rules: [allow(...except(organizationActions, "organization.delete", "projects.all", "members.assume"))],
  },
  {
    slug: "member",
    name: "Member",
    description: "Works in the projects they were added to.",
    rules: [
      allow(
        "organization.read",
        "members.read",
        "groups.read",
        "roles.read",
        "machines.read",
        "templates.read",
        "connections.read",
        "gateways.read",
        "projects.create",
        "shares.create",
        "agents.use",
      ),
    ],
  },
  {
    slug: "auditor",
    name: "Auditor",
    description: "Reads settings and the audit log, and no values.",
    rules: [
      allow(
        "organization.read",
        "members.read",
        "groups.read",
        "roles.read",
        "machines.read",
        "templates.read",
        "connections.read",
        "gateways.read",
        "audit.read",
      ),
    ],
  },
  {
    slug: "none",
    name: "No access",
    description: "Nothing until it is given.",
    rules: [allow("organization.read")],
  },
];

const reading = [
  "project.read",
  "secrets.list",
  "secrets.read",
  "syncs.read",
  "rotations.read",
  "dynamic.read",
  "bundles.read",
  "keys.read",
  "keys.verify",
  "certificates.read",
  "policies.read",
  "requests.create",
  "scanning.read",
];

export const projectRoles: Role[] = [
  {
    slug: "admin",
    name: "Administrator",
    description: "Everything in this project.",
    rules: [allow(...Object.keys(projectActions))],
  },
  {
    slug: "developer",
    name: "Developer",
    description: "Reads and changes secrets, and uses what is connected.",
    rules: [
      allow(
        ...reading,
        "access.read",
        "folders.manage",
        "secrets.write",
        "secrets.delete",
        "secrets.rollback",
        "imports.manage",
        "syncs.manage",
        "rotations.manage",
        "dynamic.lease",
        "keys.encrypt",
        "keys.decrypt",
        "keys.sign",
        "certificates.issue",
        "certificates.keys",
        "sessions.start",
      ),
    ],
  },
  {
    slug: "viewer",
    name: "Viewer",
    description: "Reads secrets and changes nothing.",
    rules: [allow(...reading)],
  },
  {
    slug: "names-only",
    name: "Names only",
    description: "Sees which secrets exist, never their values.",
    rules: [allow("project.read", "secrets.list", "requests.create")],
  },
];
