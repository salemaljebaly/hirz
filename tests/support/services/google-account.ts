import { generateKeyPairSync } from "node:crypto";
import type { Route } from "../clouds";
import { answers, type StandIn } from "./stand-in";

/** A service account of Google, and the place where it signs in. */
export function googleAccount(): { connection: StandIn["connection"]; routes: Record<string, Route>; token: string } {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = {
    ...{ type: "service_account", project_id: "shop-1", client_email: "hirz@shop-1.iam.gserviceaccount.com" },
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  const token = "google-token";
  return {
    token,
    connection: ["google-cloud", { key: JSON.stringify(account) }],
    routes: { "oauth2.googleapis.com": answers({ "POST /token": () => ({ access_token: token, expires_in: 3600 }) }) },
  };
}
