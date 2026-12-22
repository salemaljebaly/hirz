import { z } from "zod";
import { get, id } from "./route";

const day = z.iso.date();
const place = z.object({
  id,
  name: z.string(),
  environment: z.string(),
  path: z.string(),
  changedAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
});
export type InsightPlace = z.output<typeof place>;
export const insights = {
  project: get("/v1/projects/{project}/insights", {
    summary: "Secrets that got old, that nobody reads, or that repeat a value, and how much is read",
    access: "project.read",
    agent: "read",
    quiet: true,
    query: {
      staleDays: z.coerce.number().int().min(1).max(3650).default(90),
      days: z.coerce.number().int().min(1).max(90).default(30),
    },
    response: z.object({
      secrets: z.number().describe("Shared secrets that you may see. Every list below is about these."),
      stale: z.object({ count: z.number(), items: z.array(place) }).describe("Oldest first, at most 100."),
      neverRead: z.object({ count: z.number(), items: z.array(place) }),
      repeated: z
        .object({ values: z.number(), secrets: z.number(), items: z.array(z.array(place)) })
        .describe("The same value in more than one place, among the values you may read."),
      volume: z.array(z.object({ day, reads: z.number(), changes: z.number(), refused: z.number() })),
      readers: z.array(z.object({ kind: z.string(), id: z.string(), name: z.string(), reads: z.number() })),
    }),
  }),
};
