// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /login: sign in, or create an account. No passwords, ever: a passkey, GitHub, Google, or the server's OIDC
// providers (GET /api/sign-in-methods says which). A new account needs an invite (SIGNUP=invite, the default):
// /join/<code> keeps it in a cookie and comes here; a provider's callback without one comes back with
// ?error=invite_required, a dead invite link with ?error=invite_invalid. The first account on a server (its admin)
// needs the setup code the server prints in its log instead: /setup/<code> keeps it the same way (?error=
// setup_required without it, ?error=setup_invalid for a wrong or used one). ?next=<path> is where to go after (by
// way of /terms, where the server has terms the account hasn't accepted yet: server/src/terms.ts).
// An app signing in to act for someone (OAuth for agents: oauth-consent.ts) sends them here with its request,
// signed (?client_id=...&sig=...): auth-client.ts's OAuth plugin sends it with the sign-in, and the server's
// answer says where to go on (the consent page).

import type { Me, SignInMethods } from "../account-types";
import { authClient } from "./auth-client";
import { api, card, field, h, statusLine, unwrap } from "./ui";

/** Where to go after signing in: a path on this site, else home. */
function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

const ERRORS: Record<string, string> = {
  invite_required: "You need a sign-up invite from a server admin to create an account here. Open that link, then sign up. A link to a project doesn't make an account. Already have an account? Sign in with the passkey or account you used before.",
  invite_invalid: "That invite link doesn't work anymore: it was used up or it expired. Ask whoever sent it for a new one.",
  setup_required: "The first account here needs the server's setup code. Open the setup link from the server's log, then create your account.",
  setup_invalid: "That setup link doesn't work: the code is wrong, or this server's first account already exists. Check the server's log for the current link.",
};

/** An app's sign-in request is in the query (the OAuth provider signs it). */
const forApp = () => {
  const q = new URLSearchParams(location.search);
  return q.has("client_id") && q.has("sig");
};

/** After signing in: @a next, unless the server said where to go on (an app's request resumed), which
 *  better-auth's client follows itself (its redirect plugin). */
function signedIn(answer: unknown, next: string) {
  const a = answer as { redirect?: boolean; url?: string } | null;
  if (!(a?.redirect && typeof a.url === "string")) location.href = next;
}

export async function loginPage(main: HTMLElement, me: Me) {
  const next = nextPath();
  // (Signed in already with an app's request: it asked to sign in again)
  if (me.user && !forApp()) {
    location.replace(next);
    return;
  }
  document.title = "Sign in · SharedCopper";
  const m = await api<SignInMethods>("/api/sign-in-methods");
  const code = new URLSearchParams(location.search).get("error");
  const status = statusLine();
  main.classList.add("signin");
  main.append(h("header", { className: "page-head" }, h("h1", { text: "Sign in to SharedCopper" })));
  if (code) main.append(h("p", { className: "notice error", role: "alert", text: ERRORS[code] ?? `Sign-in didn't finish (${code.replace(/_/g, " ")}). Try again.` }));
  if (forApp()) main.append(h("p", { className: "notice", text: "An app wants to connect to your SharedCopper account. Sign in, then allow or deny it." }));

  if (next.startsWith("/join/")) main.append(h("p", { className: "notice", text: "Sign in to join the project you were invited to." }));

  const none = !m.passkey && !m.github && !m.google && !m.oidc.length;
  if (none) {
    main.append(card("Sign-in isn't set up", h("p", { text: "This server can't sign anyone in yet: its PUBLIC_URL isn't set (docs/deploy.md)." })));
    return;
  }

  /** A provider's sign-in: better-auth sends the browser there and back (to next; a refusal to this page). */
  const provider = (id: string, label: string) =>
    h("button", {
      type: "button",
      className: "provider",
      "data-provider": id,
      text: `Continue with ${label}`,
      onclick: async () => {
        status.set(`Going to ${label}…`);
        try {
          unwrap(await authClient.signIn.social({ provider: id, callbackURL: next, errorCallbackURL: next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`, newUserCallbackURL: next }));
        } catch (e) {
          status.set(`${label} sign-in didn't start: ${(e as Error).message}`, true);
        }
      },
    });

  const passkeyIn = h("button", {
    type: "button",
    className: "provider primary",
    id: "passkey-sign-in",
    text: "Sign in with a passkey",
    onclick: async () => {
      status.set("Waiting for your passkey…");
      try {
        signedIn(unwrap(await authClient.signIn.passkey()), next);
      } catch (e) {
        status.set(`That didn't sign you in: ${(e as Error).message}`, true);
      }
    },
  });

  const providers = h(
    "div",
    { className: "providers" },
    m.passkey ? passkeyIn : null,
    m.github ? provider("github", "GitHub") : null,
    m.google ? provider("google", "Google") : null,
    ...m.oidc.map((p) => provider(p.id, p.name)),
  );
  const signInCard = card("Sign in", providers, status.el);

  // A new account
  const canSignUp = m.firstAccount ? m.setup : m.signup === "open" || m.invited;
  if (!canSignUp) {
    const why = m.firstAccount
      ? card("New server?", h("p", { text: "This server has no accounts yet. The first one is its admin and needs the setup code: open the setup link the server printed in its log, then create your account here." }))
      : card("New here?", h("p", { text: "This server is invite-only. To create an account, open a sign-up invite link from a server admin. A link to a project doesn't make an account." }));
    main.append(signInCard, why, ...termsNote(me));
    return;
  }
  const name = field("Your name", { id: "signup-name", maxlength: "100", autocomplete: "name" });
  const made = statusLine();
  const create = h("button", { type: "submit", className: "primary", id: "passkey-sign-up", text: "Create account with a passkey" });
  const form = h(
    "form",
    {
      className: "signup",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const who = name.input.value.trim();
        if (!who) return made.set("Type your name first: it's how others see you.", true);
        create.disabled = true;
        made.set("Waiting for your passkey…");
        try {
          signedIn(unwrap(await authClient.passkey.addPasskey({ name: `Passkey added ${new Date().toISOString().slice(0, 16).replace("T", " ")}Z`, context: who, createSession: true })), next);
        } catch (e) {
          made.set(`Your account wasn't created: ${(e as Error).message}`, true);
          create.disabled = false;
        }
      },
    },
    name.el,
    create,
  );
  // (Named, not "above" or "below": the cards' order depends on why the visitor came)
  const names = [...(m.github ? ["GitHub"] : []), ...(m.google ? ["Google"] : []), ...m.oidc.map((p) => p.name)];
  const either = names.length <= 2 ? names.join(" or ") : `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
  const how = m.passkey
    ? names.length
      ? `Create an account with a passkey here, or continue with ${either}.`
      : "Create an account with a passkey here."
    : `Continue with ${either}: your account is created the first time.`;
  const intro = m.firstAccount ? `You're the first person here, so your account will be the server admin. ${how}` : m.invited ? `Your invite is ready. ${how}` : how;
  const createCard = card("Create an account", h("p", { text: intro }), m.passkey ? form : null, made.el);
  // Someone with an invite (or the first person) came to make an account: that comes first
  if (m.invited || m.firstAccount) main.append(createCard, signInCard);
  else main.append(signInCard, createCard);
  main.append(...termsNote(me));
}

/** Where the server has terms (server/src/terms.ts): that they apply. They're accepted right after signing in. */
function termsNote(me: Me): HTMLElement[] {
  if (!me.terms) return [];
  return [h("p", { className: "muted small" }, "By using SharedCopper, you agree to the ", h("a", { href: "/terms", text: "Terms of Service" }), " and ", h("a", { href: "/privacy", text: "Privacy Policy" }), ".")];
}
