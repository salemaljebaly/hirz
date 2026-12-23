import { createHmac, randomUUID } from "node:crypto";
import type { OpenService } from "@hirz/contracts";
import type { Live, Question, Work } from "./proxy";

export type Outcome = "allowed" | "refused" | "waiting" | "failed";
/** A refusal, in words that tell an agent what to do next. */
export class No extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly outcome: Outcome = "refused",
    readonly retry?: number,
  ) {
    super(message);
  }
}

/** Goes on only when a person has approved exactly this. */
export async function approved(proxy: Work, live: Live, question: Omit<Question, "token" | "wait">) {
  const { state, note } = await proxy.decide(live, { ...question, title: question.title.slice(0, 500) });
  if (state === "approved") return;
  if (state === "refused")
    throw new No(
      403,
      "person_refused",
      `A person refused this${note ? ` and said: “${note}”` : ""}. Do not try it again.`,
    );
  throw new No(
    403,
    "approval_needed",
    "A person has to approve this and was asked. Send exactly the same again in a minute. Any change needs a new approval.",
    "waiting",
    30,
  );
}

/** Asks a server of the customer. Only a clear yes counts. */
export async function askHook(live: Live, service: OpenService, about: object) {
  const { url, key } = service.hook!;
  const id = randomUUID();
  const seconds = Math.floor(Date.now() / 1000);
  const { id: session, name, holder } = live.session;
  const message = JSON.stringify({
    version: "1",
    id,
    session: { id: session, name, holder },
    service: { id: service.id, name: service.name, kind: service.kind },
    ...about,
  });
  const signature = createHmac("sha256", Buffer.from(key.replace("whsec_", ""), "base64"))
    .update(`${id}.${seconds}.${message}`)
    .digest("base64");
  let said: { decision?: unknown; message?: unknown } = {};
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(seconds),
        "webhook-signature": `v1,${signature}`,
      },
      body: message,
    });
    if (response.ok) said = JSON.parse((await response.text()).slice(0, 65_536));
  } catch {
    // The same as an answer that says nothing.
  }
  if (said?.decision === "allow") return;
  if (said?.decision === "deny")
    throw new No(403, "hook_denied", String(said.message || `${service.name} refused this.`).slice(0, 2000));
  throw new No(503, "hook_failed", `The server that decides about ${service.name} gave no answer.`, "failed", 5);
}
