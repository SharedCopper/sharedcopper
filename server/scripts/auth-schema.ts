// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The auth CLI's view of the server's better-auth options, for `bun run auth:schema` (src/db/auth-schema.ts).

import { betterAuth } from "better-auth";
import { authOptions } from "../src/auth.ts";

const providers = { clientId: "x", clientSecret: "x" };
export const auth = betterAuth(authOptions(null, { secret: "schema-only", publicUrl: "https://example.invalid", github: providers, google: providers }));
