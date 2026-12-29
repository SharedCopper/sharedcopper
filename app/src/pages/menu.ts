// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is signed in (GET /api/me), and the header every page outside the editors shares (boards.html,
// account.html, docs.html): the brand, the sections (Repositories, Workspaces switcher when signed in,
// Guide), and the account controls (Feedback, quick + New, and the grouped account menu with pending
// invitation badge, organizations, settings, admin tools, and sign out).

import type { Me } from "../account-types";
import { feedbackButton } from "../feedback/button";
import { icon, type IconName } from "../icons";
import { avatarBadge, caret, h, initials, menuButton, roleLabel, toTerms, type MenuNode } from "./ui";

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

/** A menu link with an icon and optional trailing badge. */
function menuLink(ic: IconName, text: string, href: string, badge?: HTMLElement | null) {
  return h("a", { href, className: "menu-item" }, icon(ic, "ic menu-ic"), h("span", { className: "menu-label", text }), badge ?? null);
}

/** Adds an Organizations switcher dropdown into .top-nav when signed in (once). */
function injectWorkspacesNav(m: Me) {
  const topNav = document.querySelector(".top-nav");
  if (!topNav || !m.user || topNav.querySelector("#workspaces-menu-wrap")) return;
  const orgs = m.orgs;
  const folders = m.folders;
  const seg0 = decodeURIComponent(location.pathname.split("/").filter(Boolean)[0] ?? "");
  const activeOrg = orgs.find((o) => o.slug === seg0);

  const btn = h(
    "button",
    {
      type: "button",
      className: `top-nav-btn${activeOrg ? " active" : ""}`,
      id: "workspaces-button",
      "aria-label": activeOrg ? `Organizations: ${activeOrg.name}` : "Organizations",
    },
    h("span", { text: activeOrg ? activeOrg.name : "Organizations" }),
    caret(),
  );

  const entries: MenuNode[] = [];
  if (orgs.length) {
    entries.push({ heading: "Organizations" });
    for (const o of orgs) {
      const active = o.slug === seg0;
      entries.push(
        h(
          "a",
          { href: `/${encodeURIComponent(o.slug)}`, className: `menu-item${active ? " current" : ""}` },
          avatarBadge(o.name, { size: "sm", shape: o.personal ? "circle" : "rounded", seed: o.slug }),
          h("span", { className: "menu-label-stack" }, h("span", { className: "menu-label", text: o.name }), h("span", { className: "menu-sub", text: o.personal ? `${o.slug} · Personal` : o.slug })),
          h("span", { className: "badge menu-badge", text: roleLabel[o.role] }),
        ),
      );
    }
  }
  if (folders.length) {
    if (entries.length) entries.push("separator");
    entries.push({ heading: "Shared folders" });
    for (const f of folders) {
      entries.push(
        h(
          "a",
          { href: f.url, className: "menu-item" },
          icon("folder", "ic menu-ic"),
          h("span", { className: "menu-label-stack" }, h("span", { className: "menu-label", text: f.name }), h("span", { className: "menu-sub", text: `${f.org}/${f.path}` })),
          h("span", { className: "badge menu-badge", text: roleLabel[f.role] }),
        ),
      );
    }
  }
  if (entries.length) entries.push("separator");
  entries.push(menuLink("plus", "New organization", "/settings#new-org"));

  const menu = menuButton(btn, entries);
  menu.el.id = "workspaces-menu-wrap";
  menu.menu.classList.add("workspaces-menu");
  const guide = topNav.querySelector('a[data-section="docs"]');
  if (guide) topNav.insertBefore(menu.el, guide);
  else topNav.append(menu.el);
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
  injectWorkspacesNav(m);

  const u = m.user;
  const pendingInvites = m.invitations.length;
  const button = h(
    "button",
    {
      type: "button",
      className: "account-button",
      id: "account-button",
      "aria-label": pendingInvites ? `Account: ${u.name} (${pendingInvites} pending invitation${pendingInvites === 1 ? "" : "s"})` : `Account: ${u.name}`,
    },
    h("span", { className: "avatar", "aria-hidden": "true", text: initials(u.name) }),
    h("span", { className: "account-name", "aria-hidden": "true", text: u.name }),
    pendingInvites ? h("span", { className: "invite-pill", "aria-hidden": "true", text: String(pendingInvites) }) : null,
    caret(),
  );

  const error = h("p", { className: "row-error", role: "alert" });
  const out = h("button", { type: "button", className: "menu-item danger" }, icon("signOut", "ic menu-ic"), h("span", { className: "menu-label", text: "Sign out" }));
  out.addEventListener("click", () => void signOut().catch((e) => (error.textContent = (e as Error).message)));

  const header = h(
    "div",
    { className: "menu-user", role: "presentation" },
    h("span", { className: "avatar", "aria-hidden": "true", text: initials(u.name) }),
    h(
      "div",
      { className: "menu-user-info" },
      h("div", { className: "menu-user-name" }, h("span", { text: u.name }), u.admin ? h("span", { className: "badge public menu-admin-badge", text: "Admin" }) : null),
      u.handle ? h("div", { className: "menu-user-handle", text: `@${u.handle}` }) : null,
    ),
  );

  const entries: MenuNode[] = [
    // Keep "Your page" first focusable item (keyboard navigation & tests)
    ...(u.handle ? [menuLink("user", "Your page", `/${u.handle}`)] : []),
    menuLink("settings", "Settings", "/settings"),
    ...(pendingInvites
      ? [menuLink("mail", "Invitations", "/#invitations", h("span", { className: "invite-pill", text: String(pendingInvites) }))]
      : []),
    "separator",
    { heading: "Create" },
    menuLink("plus", "New repository", "/new"),
    menuLink("org", "New organization", "/settings#new-org"),
    ...(u.admin
      ? [
          "separator" as const,
          { heading: "Server admin" },
          menuLink("mail", "Sign-up invites", "/settings#invites-section"),
          menuLink("feedback", "Feedback received", "/admin/feedback"),
          menuLink("tag", "Name requests", "/admin/names"),
        ]
      : []),
    "separator",
    // Keep "Sign out" last focusable item (keyboard navigation & tests)
    out,
  ];

  const menu = menuButton(button, entries, [header]);
  menu.menu.classList.add("account-menu");
  menu.menu.id = "account-menu";
  button.setAttribute("aria-controls", "account-menu");

  const canCreate = m.orgs.some((o) => o.role === "owner" || o.role === "editor") || m.folders.some((f) => f.role === "owner" || f.role === "editor");
  const quickNew =
    canCreate && location.pathname !== "/new"
      ? h("a", { className: "btn quiet-btn small header-new-btn", href: "/new", "aria-label": "New repository" }, icon("plus"), h("span", { text: "New" }))
      : null;

  nav.append(quickNew ?? "", feedbackButton(), menu.el, error);
  return nav;
}
