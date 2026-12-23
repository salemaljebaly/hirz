"use client";
import type { OrganizationAction, ProjectAction } from "@hirz/permissions";
import {
  BadgeCheck,
  Bot,
  Boxes,
  ChartNoAxesColumn,
  Clock,
  Cpu,
  FileLock2,
  Inbox,
  KeyRound,
  Link2,
  Network,
  Plug,
  Radio,
  RefreshCw,
  RotateCw,
  ScanSearch,
  ScrollText,
  Settings,
  Smartphone,
  SquareTerminal,
  Timer,
  Users,
  UsersRound,
  Vault,
  Worm,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useSession } from "@/lib/session";

/** The pages, in one place. The sidebar, the palette and the page titles read it. */
export const organizationPages = [
  { key: "projects", href: "/", icon: Boxes },
  { key: "requests", href: "/requests", icon: Inbox },
  { key: "people", href: "/people", icon: UsersRound, needs: "members.read" },
  { key: "shares", href: "/shares", icon: Link2, needs: "shares.create" },
  { key: "machines", href: "/machines", icon: Cpu, needs: "machines.read" },
  { key: "connections", href: "/connections", icon: Plug, needs: "connections.read" },
  { key: "gateways", href: "/gateways", icon: Network, needs: "gateways.read" },
  { key: "agents", href: "/agents", icon: Bot, needs: "agents.use" },
  { key: "audit", href: "/audit", icon: ScrollText, needs: "audit.read" },
  { key: "settings", href: "/settings", icon: Settings, needs: "organization.read" },
] as const satisfies {
  key: string;
  href: string;
  icon: typeof Boxes;
  needs?: OrganizationAction;
}[];

export const projectPages = [
  { key: "secrets", href: "", icon: KeyRound, needs: "secrets.list" },
  { key: "mobile", href: "/mobile", icon: Smartphone, needs: "secrets.list" },
  { key: "syncs", href: "/syncs", icon: RefreshCw, needs: "syncs.read" },
  { key: "rotations", href: "/rotations", icon: RotateCw, needs: "rotations.read" },
  { key: "dynamic", href: "/dynamic", icon: Timer, needs: "dynamic.read" },
  { key: "keys", href: "/keys", icon: Vault, needs: "keys.read" },
  { key: "certificates", href: "/certificates", icon: BadgeCheck, needs: "certificates.read" },
  { key: "leaks", href: "/leaks", icon: ScanSearch, needs: "scanning.read" },
  { key: "accounts", href: "/accounts", icon: SquareTerminal, needs: "project.read" },
  { key: "agents", href: "/agents", icon: Bot, needs: "bundles.read" },
  { key: "decoys", href: "/decoys", icon: Worm, needs: "decoys.manage" },
  { key: "history", href: "/history", icon: Clock, needs: "secrets.list" },
  { key: "events", href: "/events", icon: Radio, needs: "project.read" },
  { key: "insights", href: "/insights", icon: ChartNoAxesColumn, needs: "project.read" },
  { key: "access", href: "/access", icon: Users, needs: "access.read" },
  { key: "projectSettings", href: "/settings", icon: FileLock2, needs: "project.read" },
] as const satisfies { key: string; href: string; icon: typeof Boxes; needs?: ProjectAction }[];

export function usePagesOf(project?: { slug: string; actions: string[] }) {
  const t = useTranslations("nav");
  const { can } = useSession();
  return project
    ? projectPages
        .filter((page) => project.actions.includes(page.needs))
        .map((page) => ({
          ...page,
          title: t(page.key),
          href: `/projects/${project.slug}${page.href}`,
        }))
    : organizationPages
        .filter((page) => !("needs" in page) || can(page.needs))
        .map((page) => ({ ...page, title: t(page.key), href: page.href as string }));
}
