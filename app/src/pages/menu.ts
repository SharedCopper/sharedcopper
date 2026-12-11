// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is signed in (GET /api/me), and the header every page outside the editors shares (boards.html,
// account.html, docs.html): the brand, the sections (Repositories, Guide: the current one marked), and the
// account. Signed out, a Sign in button; signed in, the Feedback button (feedback/button.ts) and a button with their
// initials that opens the account menu (their page, new repository, new organization, settings, for server admins
// the feedback sent here and the name requests, sign out: ui.ts menuButton, WAI-ARIA's menu button pattern).

import type { Me } from "../account-types";
import { feedbackButton } from "../feedback/button";
import { caret, h, initials, menuButton, toTerms } from "./ui";

let me: Promise<Me | null> | null = null;

/** The pages a signed-in user who hasn't accepted the server's terms may still open (server/src/terms.ts OPEN_FIRST). */
const TERMS_OPEN = new Set(["terms", "privacy", "docs", "login"]);

/** Who is signed in, their orgs and invitations; null on a server without accounts (no data dir). Asked once. */
export function loadMe(): Promise<Me | null> {
  me ??= (async () => {
    const r = await fetch("/api/me", { headers: { accept: "application/json" } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the server didn't say who is signed in (${r.status} ${r.statusText})`);
    const m = (await r.json()) as Me;
    if (m.terms) legalLinks();
    // Signed in but the server's terms aren't accepted (server/src/terms.ts): accept them first. Only they, the guide
    // and sign-in stay open, as on the server
    if (m.termsAccepted === false && !TERMS_OPEN.has(location.pathname.split("/")[1] ?? "")) {
      toTerms();
      return new Promise<never>(() => {});
    }
    return m;
  })();
  return me;
}

/** The server's terms in the page's footer, where it has them. */
function legalLinks() {
  const foot = document.querySelector("footer.foot");
  if (foot) foot.append(" ", h("a", { href: "/terms", text: "Terms" }), " ", h("a", { href: "/privacy", text: "Privacy" }));
}

/** Sign out (better-auth's endpoint), then go to @a to. */
export async function signOut(to = "/") {
  const r = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (!r.ok) throw new Error(`Couldn't sign out (${r.status} ${r.statusText}).`);
  location.href = to;
}

/** The sign-in page's URL that comes back here afterwards. */
export const loginUrl = () => `/login?next=${encodeURIComponent(location.pathname + location.search)}`;

/** Marks the header's section for this page (aria-current): the guide under /docs, else the repositories. */
export function markSection() {
  const here = location.pathname.startsWith("/docs") ? "docs" : location.pathname === "/" ? "home" : null;
  for (const a of document.querySelectorAll<HTMLAnchorElement>(".top-nav a[data-section]")) {
    if (a.dataset.section === here) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

/** The account part of the header for @a m (null: no accounts on this server: nothing). */
export function accountMenu(m: Me | null): HTMLElement {
  markSection();
  const nav = h("nav", { className: "account", "aria-label": "Account" });
  if (!m) return nav;
  if (!m.user) {
    // (Not on the sign-in page itself)
    if (location.pathname !== "/login") nav.append(h("a", { className: "sign-in-link btn primary small", href: loginUrl(), text: "Sign in" }));
    return nav;
  }
  const u = m.user;
  const button = h(
    "button",
    { type: "button", className: "account-button", id: "account-button", "aria-label": `Account: ${u.name}` },
    h("span", { className: "avatar", "aria-hidden": "true", text: initials(u.name) }),
    h("span", { className: "account-name", "aria-hidden": "true", text: u.name }),
    caret(),
  );
  const link = (text: string, href: string) => h("a", { href, text });
  const error = h("p", { className: "row-error", role: "alert" });
  const out = h("button", { type: "button", text: "Sign out" });
  out.addEventListener("click", () => void signOut().catch((e) => (error.textContent = (e as Error).message)));
  const items = [
    ...(u.handle ? [link("Your page", `/${u.handle}`)] : []),
    link("New repository", "/new"),
    link("New organization", "/settings#new-org"),
    link("Settings", "/settings"),
    ...(u.admin ? [link("Feedback received", "/admin/feedback"), link("Name requests", "/admin/names")] : []),
    out,
  ];
  const menu = menuButton(button, items, [`Signed in as ${u.name}${u.handle ? ` (${u.handle})` : ""}`]);
  menu.menu.classList.add("account-menu");
  menu.menu.id = "account-menu";
  button.setAttribute("aria-controls", "account-menu");
  nav.append(feedbackButton(), menu.el, error);
  return nav;
}
