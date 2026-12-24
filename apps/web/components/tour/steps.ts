import type { organizationPages, projectPages } from "@/components/shell/navigation";

type PageKey = (typeof organizationPages | typeof projectPages)[number]["key"];
type Step = {
  key: "welcome" | "secrets" | "run" | "syncs" | "changes" | "agents" | "together" | "watch" | "more" | "begin";
  /** Where it is in the dashboard. */
  pages: PageKey[];
};

/** What the tour shows, in this order. A step is a scene in `scenes.tsx` and words under `tour` in the messages. */
export const steps: Step[] = [
  { key: "welcome", pages: [] },
  { key: "secrets", pages: ["secrets"] },
  { key: "run", pages: [] },
  { key: "syncs", pages: ["syncs"] },
  { key: "changes", pages: ["rotations", "dynamic"] },
  { key: "agents", pages: ["agents"] },
  { key: "together", pages: ["requests", "access", "audit"] },
  { key: "watch", pages: ["leaks", "decoys"] },
  { key: "more", pages: ["certificates", "keys", "accounts", "mobile", "gateways", "machines"] },
  { key: "begin", pages: [] },
];
