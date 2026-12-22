import { createHmac } from "node:crypto";
import type { AutoRule } from "@hirz/db";
import { ask, type Fetch, soon } from "@hirz/providers";

export type AutoQuestion = {
  id: string;
  kind: string;
  project: string;
  environment: string;
  requester: { name: string; email: string | null };
  reason: string;
  ticket: string | null;
};
const basic = (token: string) => `Basic ${Buffer.from(token).toString("base64")}`;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Asks the outside system. Only `true` is a yes. What it cannot answer throws, and the request stays with the people. */
export async function askOutside(rule: AutoRule, token: string, question: AutoQuestion, send: Fetch): Promise<boolean> {
  const { ticket, requester } = question;
  switch (rule.kind) {
    case "pagerduty": {
      if (!requester.email) return false;
      const search = new URLSearchParams({ "schedule_ids[]": rule.schedule, "include[]": "users", limit: "100" });
      type OnCalls = {
        oncalls: { schedule: { id: string } | null; user: { email?: string }; start: string; end: string }[];
      };
      const { oncalls } = await ask<OnCalls>("PagerDuty", () =>
        send(`https://api.pagerduty.com/oncalls?${search}`, {
          headers: { authorization: `Token token=${token}`, accept: "application/json" },
          signal: soon(),
        }),
      );
      const now = Date.now();
      return oncalls.some(
        (shift) =>
          shift.schedule?.id === rule.schedule &&
          !!shift.user.email &&
          same(shift.user.email, requester.email!) &&
          Date.parse(shift.start) <= now &&
          now < Date.parse(shift.end),
      );
    }
    case "jira": {
      if (!ticket || !/^[A-Z][A-Z0-9_]*-\d+$/.test(ticket)) return false;
      const { key, fields } = await ask<{ key: string; fields: { status: { name: string } } }>("Jira", () =>
        send(new URL(`/rest/api/3/issue/${ticket}?fields=status`, rule.site), {
          headers: { authorization: basic(token), accept: "application/json" },
          signal: soon(),
        }),
      );
      return key === ticket && rule.statuses.some((name) => same(name, fields.status.name));
    }
    case "servicenow": {
      if (!ticket || !/^CHG\d+$/.test(ticket)) return false;
      const search = new URLSearchParams({
        sysparm_query: `number=${ticket}`,
        sysparm_fields: "number,approval,active",
        sysparm_limit: "1",
      });
      const { result } = await ask<{ result: { number: string; approval: string; active: string }[] }>(
        "ServiceNow",
        () =>
          send(new URL(`/api/now/table/change_request?${search}`, rule.site), {
            headers: { authorization: basic(token), accept: "application/json" },
            signal: soon(),
          }),
      );
      return result[0]?.number === ticket && result[0].approval === "approved" && result[0].active === "true";
    }
    case "webhook": {
      const body = JSON.stringify({ ...question, at: new Date().toISOString() });
      const answer = await ask<{ approve?: unknown; id?: unknown }>("Your approval service", () =>
        send(rule.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "hirz-signature": `sha256=${createHmac("sha256", token).update(body).digest("hex")}`,
          },
          body,
          signal: soon(),
        }),
      );
      // It has to name the request it answers, so an answer to something else is not taken for a yes.
      return answer?.approve === true && answer.id === question.id;
    }
  }
}
