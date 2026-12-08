// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The auth CLI's view of the server's better-auth options, for `bun run auth:schema` (src/db/auth-schema.ts).
// Every sign-in method on, so every plugin's tables are generated.

import { betterAuth } from "better-auth";
import { authOptions } from "../src/auth.ts";

const client = { clientId: "x", clientSecret: "x" };
export const auth = betterAuth(
  authOptions(null, {
    secret: "schema-only-schema-only-schema-only",
    publicUrl: "https://example.invalid",
    github: client,
    google: client,
    oidc: [{ id: "oidc", name: "OIDC", discoveryUrl: "https://example.invalid/.well-known/openid-configuration", ...client }],
    signup: "invite",
  }),
);
