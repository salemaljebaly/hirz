# Syncs, webhooks and notices

Hirz copies secrets into other services and tells your programs and your team what happened.

## Send secrets to another service

1. Open **Connections** and connect the service. The credential is tried first and stored only when it works. Nobody can read it again.
2. In the project open **Syncs** and make a new one: an environment, a folder and where it goes.
3. Look at what would happen. Nothing is sent before that. Exactly this plan is carried out when you start it, or nothing.

From then on every change goes there by itself.

- What somebody else put there stays, unless you choose otherwise.
- What was changed there by hand is put back, or you are told, as you wish. Some services show only names, so nobody can see such a change there. The plan says so.
- When a sync would delete a lot, it stops and asks.
- When you stop a sync, what it made there stays, or is deleted, as you choose.

Most services were tested against a stand-in that behaves as their documentation says, not yet with a real account.

## Tell others what happens

Under **Events** a project shows what happened in the last 14 days. **Webhooks and channels** sends it on: to a program of yours, to Slack, to Microsoft Teams or by mail. No event ever holds the value of a secret.

Events arrive in order. While the other side does not answer they wait. Each one can come twice, so compare `webhook-id`.

Your program checks that a message is from here with the signing key, as [Standard Webhooks](https://www.standardwebhooks.com) describes it:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function fromHirz(headers, body, key) {
  const said = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`;
  const mine = createHmac("sha256", Buffer.from(key.replace("whsec_", ""), "base64"))
    .update(said)
    .digest();
  const fresh = Math.abs(Date.now() / 1000 - Number(headers["webhook-timestamp"])) < 300;
  return (
    fresh &&
    headers["webhook-signature"].split(" ").some((one) => {
      const theirs = Buffer.from(one.replace("v1,", ""), "base64");
      return theirs.length === mine.length && timingSafeEqual(theirs, mine);
    })
  );
}
```

`GET /v1/projects/{project}/events/stream` sends the same events as they happen, without a webhook.

## What you are told yourself

The bell shows what needs you: a request, a decision, a secret that is due, a sync that stopped. In your account you choose which of them also come by mail.
