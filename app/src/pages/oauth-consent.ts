// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /oauth/consent: an app (an MCP client, such as Claude) asks to act for the signed-in person (plans/mcp-agents.md
// step 8). better-auth's OAuth provider (server/src/auth.ts: mcp()) sends the browser here from
// /api/auth/oauth2/authorize with the request, signed, in the query; Allow or Deny answers it
// (POST /api/auth/oauth2/consent) and goes where the server says: back to the app with a code, or an error. The app
// then has what the account has, over MCP only, until it's disconnected in Settings -> Connected apps.

import type { Me } from "../account-types";
import { loginUrl } from "./menu";
import { card, h, statusLine } from "./ui";

/** The app as the server knows it (GET /api/auth/oauth2/public-client: from its metadata document). */
interface PublicClient {
  client_id: string;
  client_name?: string;
  client_uri?: string;
  logo_uri?: string;
}

/** @a s as a URL when it's an https one (an app's own claim: linked only then), else null. */
function httpsUrl(s: string | undefined): URL | null {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

export async function consentPage(main: HTMLElement, me: Me) {
  document.title = "Connect an app · SharedCopper";
  main.classList.add("signin");
  const query = new URLSearchParams(location.search);
  const clientId = query.get("client_id");
  if (!clientId || !query.get("sig")) {
    main.append(card("Nothing to allow", h("p", { text: "An app that wants to connect to your account opens this page itself. Start from the app." })));
    return;
  }
  if (!me.user) {
    location.replace(loginUrl());
    return;
  }

  const r = await fetch(`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`, { headers: { accept: "application/json" } });
  if (!r.ok) {
    main.append(card("Unknown app", h("p", { text: "SharedCopper couldn't read this app's details, so it can't connect. Try again from the app." })));
    return;
  }
  const app = (await r.json()) as PublicClient;
  const name = app.client_name?.trim() || httpsUrl(clientId)?.host || clientId;
  const home = httpsUrl(app.client_uri);
  // Where its details come from (a metadata document's address: the one part the app can't just claim), shown when
  // it isn't on the app's own website
  const source = httpsUrl(clientId);
  const showId = !home || source?.host !== home.host;
  // Where the browser goes after: scheme and host (http://localhost for an agent on this computer)
  let back: string | null = null;
  try {
    const u = new URL(query.get("redirect_uri") ?? "");
    back = u.host ? `${u.protocol}//${u.host}` : `${u.protocol}${u.pathname}`;
  } catch {
    back = null;
  }

  const status = statusLine();
  const answer = async (accept: boolean) => {
    for (const b of [allow, deny]) b.disabled = true;
    status.set(accept ? "Connecting…" : "Telling the app…");
    try {
      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ accept, oauth_query: location.search.slice(1) }),
      });
      const body = (await res.json().catch(() => null)) as { url?: string; message?: string; error_description?: string } | null;
      if (!res.ok || !body?.url) throw new Error(body?.error_description ?? body?.message ?? `${res.status}`);
      location.href = body.url;
    } catch (e) {
      status.set(`That didn't go through: ${(e as Error).message}. Start again from the app.`, true);
      for (const b of [allow, deny]) b.disabled = false;
    }
  };
  const allow = h("button", { type: "button", className: "primary", id: "consent-allow", text: "Allow", onclick: () => void answer(true) });
  const deny = h("button", { type: "button", id: "consent-deny", text: "Deny", onclick: () => void answer(false) });

  main.append(
    h("header", { className: "page-head" }, h("h1", { text: `Connect ${name}?` })),
    card(
      "What allowing it means",
      h(
        "p",
        {},
        "It can read and edit your boards, schematics, and projects over MCP, with the same access as ",
        h("strong", { text: me.user.name }),
        me.user.handle ? ` (${me.user.handle})` : "",
        ". Only allow it if you just started connecting it yourself.",
      ),
      h(
        "ul",
        { className: "consent-facts" },
        home ? h("li", {}, "App website: ", h("a", { href: home.href, target: "_blank", rel: "noopener noreferrer", text: home.host })) : null,
        showId ? h("li", {}, "App ID: ", h("code", { text: clientId })) : null,
        back ? h("li", {}, "Returns to: ", h("code", { text: back })) : null,
        h("li", {}, "Afterwards you can make its edits wait for review, or disconnect it, in ", h("a", { href: "/settings#apps", target: "_blank", rel: "noopener", text: "Settings" }), "."),
      ),
      h("div", { className: "consent-actions" }, allow, deny),
      status.el,
    ),
  );
}
