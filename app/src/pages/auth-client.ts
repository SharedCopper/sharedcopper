// SPDX-License-Identifier: AGPL-3.0-or-later
//
// better-auth's browser client, with the plugins the server runs (server/src/auth.ts): organizations, passkeys
// (WebAuthn through @simplewebauthn/browser), API keys, and the OAuth provider's (an agent's app signing in:
// on /login, a sign-in carries the app's signed request, and the server answers where to resume it). Only the
// account pages load it.

import { apiKeyClient } from "@better-auth/api-key/client";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/client";
import { organizationClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({ plugins: [organizationClient(), passkeyClient(), apiKeyClient(), oauthProviderClient()] });
