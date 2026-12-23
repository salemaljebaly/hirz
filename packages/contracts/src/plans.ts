/**
 * What the hosted service sells: size, support and hosting. Every feature is
 * in every plan, so there is no place here to write one down. A server that
 * sells nothing has no plans and no limits.
 */
export const sizes = ["people", "projects", "secrets", "requests"] as const;
export type Size = (typeof sizes)[number];
/** `requests` is a month of requests to the API. Going over it is told, and never stops anything. */
export type PlanSize = Record<Size, number | null>;
export type Plan = {
  /** US cents a month. Nothing means that it is agreed with each customer. */
  cents: number | null;
  size: PlanSize;
  support: "community" | "mail" | "first" | "person";
  hosting: "shared" | "own";
};
export const plans = {
  free: {
    cents: 0,
    size: { people: 5, projects: 5, secrets: 1000, requests: 250_000 },
    support: "community",
    hosting: "shared",
  },
  team: {
    cents: 2500,
    size: { people: 25, projects: 50, secrets: 10_000, requests: 2_500_000 },
    support: "mail",
    hosting: "shared",
  },
  business: {
    cents: 19_900,
    size: { people: 150, projects: 500, secrets: 100_000, requests: 25_000_000 },
    support: "first",
    hosting: "shared",
  },
  own: {
    cents: null,
    size: { people: null, projects: null, secrets: null, requests: null },
    support: "person",
    hosting: "own",
  },
} as const satisfies Record<string, Plan>;
export type PlanName = keyof typeof plans;
export const planNames = Object.keys(plans) as [PlanName, ...PlanName[]];
