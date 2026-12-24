"use client";
import { passkeyClient } from "@better-auth/passkey/client";
import { inferAdditionalFields, twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

export const auth = createAuthClient({
  basePath: "/api/auth",
  plugins: [
    twoFactorClient(),
    passkeyClient(),
    inferAdditionalFields({
      user: { language: { type: "string", required: false }, toured: { type: "boolean", required: false } },
    }),
  ],
});
