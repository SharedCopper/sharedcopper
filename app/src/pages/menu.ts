// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is signed in (GET /api/me), and the account menu in a page's header: signed out, a Sign in link; signed in,
// a button with their initials that opens a menu (their page, new repository, settings, sign out). A menu
// button and role="menu" (WAI-ARIA's menu button pattern): Enter, Space or ArrowDown opens it on the first item,
// arrows move, Escape closes it and returns to the button.

import type { Me } from "../account-types";
import { h, initials } from "./ui";

let me: Promise<Me | null> | null = null;

/** Who is signed in, their orgs and invitations; null on a server without accounts (no data dir). Asked once. */
export function loadMe(): Promise<Me | null> {
  me ??= (async () => {
    const r = await fetch("/api/me", { headers: { accept: "application/json" } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`the server didn't say who is signed in (${r.status} ${r.statusText})`);
    return (await r.json()) as Me;
  })();
  return me;
}

/** Sign out (better-auth's endpoint), then go to @a to. */
export async function signOut(to = "/") {
  const r = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (!r.ok) throw new Error(`Couldn't sign out (${r.status} ${r.statusText}).`);
  location.href = to;
}

/** The sign-in page's URL that comes back here afterwards. */
export const loginUrl = () => `/login?next=${encodeURIComponent(location.pathname + location.search)}`;

/** The account menu for @a m (null: no accounts on this server: nothing). */
export function accountMenu(m: Me | null): HTMLElement {
  const nav = h("nav", { className: "account", "aria-label": "Account" });
  if (!m) return nav;
  if (!m.user) {
    nav.append(h("a", { className: "sign-in-link", href: loginUrl(), text: "Sign in" }));
    return nav;
  }
  const u = m.user;
  const button = h(
    "button",
    { type: "button", className: "account-button", id: "account-button", "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": "account-menu" },
    h("span", { className: "avatar", "aria-hidden": "true", text: initials(u.name) }),
    h("span", { className: "account-name", text: u.name }),
  );
  const item = (text: string, href: string | null, onClick?: () => void) => {
    const el = href ? h("a", { role: "menuitem", href, tabindex: "-1", text }) : h("button", { type: "button", role: "menuitem", tabindex: "-1", text });
    if (onClick) el.addEventListener("click", onClick);
    return el;
  };
  const error = h("p", { className: "row-error", role: "alert" });
  const items = [
    ...(u.handle ? [item(`${u.handle} (personal)`, `/${u.handle}`)] : []),
    item("New repository", "/new"),
    item("Settings", "/settings"),
    item("Sign out", null, () => void signOut().catch((e) => (error.textContent = (e as Error).message))),
  ];
  const menu = h("div", { className: "account-menu", id: "account-menu", role: "menu", "aria-labelledby": "account-button", hidden: true }, ...items);
  const open = (focus: number) => {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    items[(focus + items.length) % items.length].focus();
  };
  const close = (refocus: boolean) => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  };
  button.addEventListener("click", () => (menu.hidden ? open(0) : close(false)));
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") (e.preventDefault(), open(0));
    else if (e.key === "ArrowUp") (e.preventDefault(), open(-1));
  });
  menu.addEventListener("keydown", (e) => {
    const at = (items as HTMLElement[]).indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") (e.preventDefault(), close(true));
    else if (e.key === "ArrowDown") (e.preventDefault(), items[(at + 1) % items.length].focus());
    else if (e.key === "ArrowUp") (e.preventDefault(), items[(at - 1 + items.length) % items.length].focus());
    else if (e.key === "Home") (e.preventDefault(), items[0].focus());
    else if (e.key === "End") (e.preventDefault(), items[items.length - 1].focus());
    else if (e.key === "Tab") close(false);
  });
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !nav.contains(e.target as Node)) close(false);
  });
  nav.append(button, menu, error);
  return nav;
}
